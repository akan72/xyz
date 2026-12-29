#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

OUT=../public/terminal-assets
WORK=$(mktemp -d)
container=
jobs=()
cleanup() {
    # A failed conversion can leave the background scanner running.
    if [[ -s "$WORK/scan.cid" ]]; then
        docker rm -f "$(cat "$WORK/scan.cid")" >/dev/null 2>&1 || true
    fi
    if (( ${#jobs[@]} )); then
        kill "${jobs[@]}" 2>/dev/null || true
        wait "${jobs[@]}" 2>/dev/null || true
    fi
    if [[ -n "$container" ]]; then docker rm "$container" >/dev/null; fi
    rm -rf "$WORK"
}
trap cleanup EXIT

GITLEAKS=ghcr.io/gitleaks/gitleaks:v8.30.1@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f
# Package downloads are build-time only; the exported guest has no network.
docker build --platform linux/386 --tag xyz-terminal .
container=$(docker create --platform linux/386 --network none xyz-terminal)
docker export "$container" -o "$WORK/rootfs.tar"
tar -f "$WORK/rootfs.tar" --delete .dockerenv || true

# The scan only reads the exported image, so it runs beside the conversion. The
# script waits for it before anything reaches public/.
docker run --rm --cidfile "$WORK/scan.cid" --network none -v "$WORK/rootfs.tar:/rootfs.tar:ro" -v "$PWD/gitleaks.toml:/gitleaks.toml:ro" \
    --entrypoint sh "$GITLEAKS" -ec '
        mkdir /scan && tar -xf /rootfs.tar -C /scan
        if [ -n "$(find /scan/home /scan/root \( -name .ssh -o -name .gnupg -o -name .aws -o -name .netrc -o -name ".*history" -o -name "id_ed25519*" -o -name "id_rsa*" \) -print -quit)" ]; then
            echo "Unexpected credentials or history path in guest home" >&2
            exit 1
        fi
        find /scan -type l -delete
        gitleaks dir --no-banner --redact=100 --max-archive-depth 2 --config /gitleaks.toml /scan
    ' > "$WORK/scan.log" 2>&1 &
scan=$!
jobs+=("$scan")

mkdir -p "$WORK/assets/flat"
# Use the packers from the same upstream revision as the locked v86 runtime.
V86_TOOLS=https://raw.githubusercontent.com/copy/v86/315b2b0b758703ef0e6cc7b4088d6068f83f3c20/tools
for script in fs2json.py copy-to-sha256.py; do
    curl -fsSL --retry 5 --retry-all-errors "$V86_TOOLS/$script" -o "$WORK/$script"
done
sha256sum -c <<EOF
546b0ce7d0b172fa855587209318a8d473bce6de23fa327ceeb5b6c115fda23f  $WORK/fs2json.py
7bfb94736afbb9753b6deea922184eec2f9b205be0214bc5f9866cf990bfa77c  $WORK/copy-to-sha256.py
EOF
# Keep the original demo's compression level; upstream level 19 is much slower.
sed -i 's/level=19/level=7/g' "$WORK/copy-to-sha256.py"
python3 "$WORK/fs2json.py" --zstd --out "$WORK/assets/fs.json" "$WORK/rootfs.tar"
# Keep boot diagnostics visible in CI instead of logging every guest path.
python3 "$WORK/copy-to-sha256.py" --zstd "$WORK/rootfs.tar" "$WORK/assets/flat" >"$WORK/copy.log" 2>&1 || {
    tail -20 "$WORK/copy.log" >&2
    exit 1
}
cp ../node_modules/v86/build/v86.wasm ../node_modules/ghostty-web/ghostty-vt.wasm "$WORK/assets/"
# Only the build boots from the kernel. Restores start from saved RAM.
tar -xOf "$WORK/rootfs.tar" boot/vmlinuz > "$WORK/assets/vmlinuz"

NERD_FONTS=v3.4.0
NERD_FONTS_SHA256=8e617904b980fe3648a4b116808788fe50c99d2d495376cb7c0badbd8a564c47
curl -fsSL --retry 5 --retry-all-errors "https://github.com/ryanoasis/nerd-fonts/releases/download/$NERD_FONTS/NerdFontsSymbolsOnly.zip" -o "$WORK/symbols.zip"
echo "$NERD_FONTS_SHA256  $WORK/symbols.zip" | sha256sum -c -
unzip -q "$WORK/symbols.zip" SymbolsNerdFontMono-Regular.ttf -d "$WORK/assets"
unzip -p "$WORK/symbols.zip" LICENSE > "$WORK/assets/nerd-fonts-license.txt"
python3 subset-icons.py "$WORK/rootfs.tar" "$WORK/assets/SymbolsNerdFontMono-Regular.ttf"

# Each boot uses the same read-only scanned filesystem and writes its own state.
(node build-state.ts "$WORK/assets" --shell && node verify-shell.ts "$WORK/assets") &
shell_snapshot=$!
jobs+=("$shell_snapshot")
node build-state.ts "$WORK/assets"
wait "$shell_snapshot"
jobs=("$scan")

# Record the packs and check the restored demo at once, each in its own VM.
replay_snapshot() {
    local status
    node build-packs.ts "$WORK/assets" "$1" "$WORK/quiet" || {
        status=$?
        if (( status != 75 )); then return "$status"; fi
        echo "Guest stalled. Replaying $1 from the unchanged snapshot once." >&2
        node build-packs.ts "$WORK/assets" "$1" "$WORK/quiet"
    }
}
declare -A tasks
for task in record layout slots; do
    replay_snapshot "$task" > "$WORK/$task.log" 2>&1 &
    tasks[$task]=$!
    jobs+=("$!")
done
tasks[scan]=$scan
failed=0
for task in scan record slots layout; do
    # The other VMs have stopped, so the layout check can time the editors.
    if [[ "$task" == layout ]]; then touch "$WORK/quiet"; fi
    status=0
    wait "${tasks[$task]}" || status=$?
    echo "----- $task (exit $status, ${SECONDS}s) -----"
    cat "$WORK/$task.log"
    if (( status )); then failed=1; fi
done
jobs=()
if (( failed )); then
    echo "The secret scan, pack recording or snapshot checks failed" >&2
    exit 1
fi
python3 explore-files.py "$WORK/rootfs.tar" "$WORK/assets/explore.json"
rm -f "$WORK/assets/shell-inodes.json"
rm -rf "$WORK/assets/flat" "$WORK/assets/fs.json" "$WORK/assets/vmlinuz" "$WORK/assets/shell-files.json"

# Retry the larger tutorial snapshot in small parts.
for mode in state shell; do
    dir="$WORK/assets/$mode"
    mkdir "$dir"
    echo "$mode snapshot: $(stat -c %s "$dir.bin.zst") bytes"
    # A one-part shell can transfer straight from the page to the VM.
    size=2M
    if [[ "$mode" == shell ]]; then size=4M; fi
    split -b "$size" -d -a 3 "$dir.bin.zst" "$dir/part-"
    find "$dir" -name 'part-*' -type f | wc -l > "$dir/count.json"
    rm "$dir.bin.zst"
done
(
    cd "$WORK/assets"
    sha256sum explore.json tutorial-screen.json state/part-* state/count.json shell/part-* shell/count.json shell-disk.bin packs/index.json | sha256sum | cut -d ' ' -f 1 > version.txt
)

if [[ -n "$(find "$WORK/assets" -type f -size +25M -print -quit)" ]] ||
    [[ $(find "$WORK/assets" -type f | wc -l) -gt 256 ]]; then
    echo "Terminal assets exceed the Cloudflare Workers static assets budget" >&2
    exit 1
fi
rm -rf "$OUT"
mv "$WORK/assets" "$OUT"
echo "$(find "$OUT" -type f | wc -l) terminal assets"
du -sh "$OUT"
