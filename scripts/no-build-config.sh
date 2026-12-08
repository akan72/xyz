#!/bin/sh
# Writes wrangler.toml without its [build] table to wrangler.prebuilt.toml, for
# the deploy job in .github/workflows/deploy.yml. That job deploys a build it
# downloaded, so wrangler must not run the build command next to the token.
# Usage, from the repo root: sh scripts/no-build-config.sh [in] [out]
set -eu
in="${1:-wrangler.toml}"
out="${2:-wrangler.prebuilt.toml}"
awk '/^\[build\][[:space:]]*(#.*)?$/ { skip = 1; next } /^\[/ { skip = 0 } !skip' "$in" >"$out"
if grep -q '^\[build' "$out"; then
  echo "::error::$out still has a [build] table" >&2
  exit 1
fi
