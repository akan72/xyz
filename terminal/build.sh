#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

OUT=../public/terminal-assets
WORK=$(mktemp -d)
container=
cleanup() {
    if [[ -n "$container" ]]; then docker rm "$container" >/dev/null; fi
    rm -rf "$WORK"
}
trap cleanup EXIT

GITLEAKS=ghcr.io/gitleaks/gitleaks:v8.30.1@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f
# Package downloads are build-time only; the exported guest has no network.
build_hosts=()
if [[ -n "${DEBIAN_MIRROR_IP:-}" ]]; then
    build_hosts+=(--add-host "deb.debian.org:${DEBIAN_MIRROR_IP}")
fi
docker build --network "${DOCKER_BUILD_NETWORK:-default}" "${build_hosts[@]}" --platform linux/386 --tag xyz-terminal .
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
python3 v86-tools/fs2json.py --zstd --out "$WORK/assets/fs.json" "$WORK/rootfs.tar"
python3 v86-tools/copy-to-sha256.py --zstd "$WORK/rootfs.tar" "$WORK/assets/flat"
cp ../node_modules/v86/build/v86.wasm ../node_modules/ghostty-web/ghostty-vt.wasm "$WORK/assets/"
cp v86-bios/seabios.bin v86-bios/vgabios.bin "$WORK/assets/"

NERD_FONTS=v3.4.0
NERD_FONTS_SHA256=8e617904b980fe3648a4b116808788fe50c99d2d495376cb7c0badbd8a564c47
curl -fsSL "https://github.com/ryanoasis/nerd-fonts/releases/download/$NERD_FONTS/NerdFontsSymbolsOnly.zip" -o "$WORK/symbols.zip"
echo "$NERD_FONTS_SHA256  $WORK/symbols.zip" | sha256sum -c -
unzip -q "$WORK/symbols.zip" SymbolsNerdFontMono-Regular.ttf -d "$WORK/assets"

node build-state.mjs "$WORK/assets"
node build-packs.mjs "$WORK/assets"

mkdir "$WORK/assets/state"
split -b 16M -d -a 3 "$WORK/assets/state.bin.zst" "$WORK/assets/state/part-"
printf '%s\n' "$(find "$WORK/assets/state" -type f | wc -l)" > "$WORK/assets/state/count.json"
rm "$WORK/assets/state.bin.zst"

if [[ -n "$(find "$WORK/assets" -type f -size +25M -print -quit)" ]] ||
    [[ $(find "$WORK/assets" -type f | wc -l) -gt 19000 ]]; then
    echo "Terminal assets exceed the Cloudflare Workers static assets budget" >&2
    exit 1
fi
rm -rf "$OUT"
mv "$WORK/assets" "$OUT"
du -sh "$OUT"
