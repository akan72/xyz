#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

OUT=../public/terminal-assets
WORK=$(mktemp -d)
container=
cleanup() {
    if [[ -n "${shell_pid:-}" ]]; then
        kill "$shell_pid" 2>/dev/null || true
        wait "$shell_pid" 2>/dev/null || true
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

docker run --rm --network none -v "$WORK/rootfs.tar:/rootfs.tar:ro" -v "$PWD/gitleaks.toml:/gitleaks.toml:ro" \
    --entrypoint sh "$GITLEAKS" -ec '
        mkdir /scan && tar -xf /rootfs.tar -C /scan
        if [ -n "$(find /scan/home /scan/root \( -name .ssh -o -name .gnupg -o -name .aws -o -name .netrc -o -name ".*history" -o -name "id_ed25519*" -o -name "id_rsa*" \) -print -quit)" ]; then
            echo "Unexpected credentials or history path in guest home" >&2
            exit 1
        fi
        find /scan -type l -delete
        gitleaks dir --no-banner --redact=100 --max-archive-depth 2 --config /gitleaks.toml /scan
    '

mkdir -p "$WORK/assets/flat"
python3 explore-files.py "$WORK/rootfs.tar" "$WORK/assets/explore.json"
# Use the packers from the same upstream revision as the locked v86 runtime.
V86_TOOLS=https://raw.githubusercontent.com/copy/v86/315b2b0b758703ef0e6cc7b4088d6068f83f3c20/tools
for script in fs2json.py copy-to-sha256.py; do
    curl -fsSL "$V86_TOOLS/$script" -o "$WORK/$script"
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
curl -fsSL "https://github.com/ryanoasis/nerd-fonts/releases/download/$NERD_FONTS/NerdFontsSymbolsOnly.zip" -o "$WORK/symbols.zip"
echo "$NERD_FONTS_SHA256  $WORK/symbols.zip" | sha256sum -c -
unzip -q "$WORK/symbols.zip" SymbolsNerdFontMono-Regular.ttf -d "$WORK/assets"
unzip -p "$WORK/symbols.zip" LICENSE > "$WORK/assets/nerd-fonts-license.txt"
python3 subset-icons.py "$WORK/rootfs.tar" "$WORK/assets/SymbolsNerdFontMono-Regular.ttf"

# Independent boots share the same scanned, read-only filesystem input.
node build-state.mjs "$WORK/assets" --shell &
shell_pid=$!
node build-state.mjs "$WORK/assets" || {
    status=$?
    if (( status != 75 )); then exit "$status"; fi
    echo "Silent login. Booting the scanned image again once." >&2
    node build-state.mjs "$WORK/assets"
}
wait "$shell_pid"
shell_pid=
node verify-shell.mjs "$WORK/assets"
# Keep the stock boot path. Profile the tutorial with the exact CPU shipped
# to the browser, using the same JS API as the locked npm package.
bash build-emulator.sh "$WORK"
cp "$WORK/v86/build/v86.wasm" "$WORK/assets/v86.wasm"
# A silent guest must pass the entire replay from a fresh restore.
node build-packs.mjs "$WORK/assets" || {
    status=$?
    if (( status != 75 )); then exit "$status"; fi
    echo "Guest stalled. Replaying the unchanged snapshot once." >&2
    node build-packs.mjs "$WORK/assets"
}
node build-pages.mjs "$WORK/assets"
rm -f "$WORK/assets/shell-inodes.json"
rm -rf "$WORK/assets/flat" "$WORK/assets/fs.json" "$WORK/assets/vmlinuz" "$WORK/assets/shell-files.json"

for mode in state shell; do
    dir="$WORK/assets/$mode"
    mkdir "$dir"
    echo "$mode snapshot: $(stat -c %s "$dir.bin.zst") bytes"
    # One-part snapshots transfer straight from the page to the VM.
    split -b 4M -d -a 3 "$dir.bin.zst" "$dir/part-"
    find "$dir" -name 'part-*' -type f | wc -l > "$dir/count.json"
    rm "$dir.bin.zst"
done
(
    cd "$WORK/assets"
    sha256sum v86.wasm pages/*.bin tutorial-disk.bin explore.json tutorial-screen.json state/part-* state/count.json shell/part-* shell/count.json shell-disk.bin packs/index.json | sha256sum | cut -d ' ' -f 1 > version.txt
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
