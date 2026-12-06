#!/usr/bin/env bash
# DEMO: builds the terminal's VM image (terminal/Dockerfile) and converts it
# into files v86 loads on demand, in public/terminal/. Then build-state.mjs
# boots it once and saves the booted machine, so visitors skip the boot.
#
# Docker runs in a Linux VM that can run 32-bit x86 containers. On the Mac
# mini that's a Lima VM (Lima mounts ~ read-only, so results are copied out):
#   limactl start --name=v86build template:docker
#   limactl shell v86build -- sudo apt-get install -y qemu-user-binfmt python3-zstandard
set -euo pipefail
cd "$(dirname "$0")"

VM=${VM:-v86build}
OUT=../public/terminal          # served by the site, ignored by git
WORK=$(limactl shell "$VM" -- sh -c 'echo $HOME')/xyz-terminal
HERE=$(pwd)
# The secret scanner, pinned by digest like the image's base images
GITLEAKS=ghcr.io/gitleaks/gitleaks:v8.30.1@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f

limactl shell "$VM" -- bash -euo pipefail -c "
    rm -rf '$WORK' && mkdir -p '$WORK'
    docker build --platform linux/386 --tag xyz-terminal '$HERE'
    docker rm -f xyz-terminal >/dev/null 2>&1 || true
    docker create --platform linux/386 --name xyz-terminal xyz-terminal >/dev/null
    docker export xyz-terminal -o '$WORK/rootfs.tar'
    docker rm xyz-terminal >/dev/null
    tar -f '$WORK/rootfs.tar' --delete .dockerenv || true
    # Every file visitors can download is in rootfs.tar. Scan it all for
    # secrets (keys, tokens, credentials) and stop the build on any find.
    # Findings are printed redacted; gitleaks.toml lists the reviewed ones.
    docker run --rm --network none -v '$WORK/rootfs.tar:/rootfs.tar:ro' -v '$HERE/gitleaks.toml:/gitleaks.toml:ro' \
        --entrypoint sh '$GITLEAKS' -c 'mkdir /scan && tar -xf /rootfs.tar -C /scan &&
            gitleaks dir --no-banner --verbose --redact --max-archive-depth 2 --config /gitleaks.toml /scan'
    python3 '$HERE/v86-tools/fs2json.py' --zstd --out '$WORK/fs.json' '$WORK/rootfs.tar'
    mkdir -p '$WORK/flat'
    python3 '$HERE/v86-tools/copy-to-sha256.py' --zstd '$WORK/rootfs.tar' '$WORK/flat'
    du -sh '$WORK/rootfs.tar' '$WORK/flat'
    tar -C '$WORK' -cf '$WORK/out.tar' flat fs.json
"

rm -rf "$OUT/flat" "$OUT/fs.json"
mkdir -p "$OUT"
# One file copies much faster than thousands
limactl copy "$VM:$WORK/out.tar" "$OUT/out.tar"
tar -C "$OUT" -xf "$OUT/out.tar" && rm "$OUT/out.tar"

# v86 itself: the npm package has the emulator but not the BIOS images
cp ../node_modules/v86/build/v86.wasm "$OUT/"
cp v86-bios/seabios.bin v86-bios/vgabios.bin "$OUT/"

# The icons nvim-tree, bufferline, lualine and tmux-powerline draw (Nerd Fonts' symbols only, MIT)
NERD_FONTS=v3.4.0
NERD_FONTS_SHA256=8e617904b980fe3648a4b116808788fe50c99d2d495376cb7c0badbd8a564c47
tmp=$(mktemp -d)
curl -fsSL "https://github.com/ryanoasis/nerd-fonts/releases/download/$NERD_FONTS/NerdFontsSymbolsOnly.zip" -o "$tmp/symbols.zip"
echo "$NERD_FONTS_SHA256  $tmp/symbols.zip" | shasum -a 256 -c - >/dev/null
unzip -o -q "$tmp/symbols.zip" SymbolsNerdFontMono-Regular.ttf -d "$OUT"
rm -rf "$tmp"
echo "Built $OUT. Next: node terminal/build-state.mjs"
