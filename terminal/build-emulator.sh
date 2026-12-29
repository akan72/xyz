#!/usr/bin/env bash
set -euo pipefail
# Exactly the upstream source used by the locked v86 JS and snapshot tools.
work=$1
archive="$work/v86.tar.gz"
curl --retry 3 -fsSL "https://codeload.github.com/copy/v86/tar.gz/315b2b0b758703ef0e6cc7b4088d6068f83f3c20" -o "$archive"
echo "9b4ad1e6ec8a8392a6a23fdba7355159aa8d9e868860914a8ad5bd20371b032e  $archive" | sha256sum -c -
mkdir "$work/v86"
tar -xzf "$archive" --strip-components=1 -C "$work/v86"
patch -d "$work/v86" -p1 --fuzz=0 < v86-pages.patch
make -C "$work/v86" -j2 build/v86.wasm
