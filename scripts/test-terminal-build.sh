#!/usr/bin/env bash
# Run from the integrated TypeScript checkout. Exercise the build tail with inert VM tasks.
set -euo pipefail
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
export WORK="$scratch/work"
export OUT="$scratch/public"
mkdir -p "$WORK/assets/flat" "$scratch/bin"
cat > "$scratch/bin/python3" <<'PYTHON'
#!/usr/bin/env bash
set -eu
test "$1" = explore-files.py
printf '{}\n' > "$3"
PYTHON
chmod +x "$scratch/bin/python3"
cat > "$scratch/bin/node" <<'NODE'
#!/usr/bin/env bash
set -euo pipefail
case "$1:${3:-}" in
  build-state.ts:--shell)
    touch "$WORK/shell-started"
    until [[ -f "$WORK/demo-started" ]]; do sleep 0.02; done
    echo shell > "$2/shell.bin.zst"
    echo table > "$2/shell-inodes.json"
    ;;
  build-state.ts:)
    touch "$WORK/demo-started"
    until [[ -f "$WORK/shell-started" ]]; do sleep 0.02; done
    echo state > "$2/state.bin.zst"
    ;;
  verify-shell.ts:)
    test -s "$2/shell.bin.zst"
    test -s "$2/shell-inodes.json"
    echo metadata > "$2/shell-disk.bin"
    touch "$WORK/replayed-shell"
    ;;
  build-packs.ts:record)
    echo '{}' > "$2/tutorial-screen.json"
    mkdir -p "$2/packs"
    echo '{}' > "$2/packs/index.json"
    touch "$WORK/recorded"
    ;;
  build-packs.ts:slots)
    if [[ ! -e "$WORK/first-attempt" ]]; then
        touch "$WORK/first-attempt"
        exit 75
    fi
    touch "$WORK/slots-verified"
    ;;
  build-packs.ts:layout)
    until [[ -f "$4" ]]; do sleep 0.02; done
    test -f "$WORK/recorded"
    test -f "$WORK/slots-verified"
    test -f "$WORK/replayed-shell"
    test -f "$WORK/scanned"
    ;;
  *) exit 2 ;;
esac
NODE
chmod +x "$scratch/bin/node"
export PATH="$scratch/bin:$PATH"
{
  printf '%s\n' '#!/usr/bin/env bash' 'set -euo pipefail'  \
    '(touch "$WORK/scanned") > "$WORK/scan.log" 2>&1 &' 'scan=$!' 'jobs=("$scan")'
  sed -n '/^# Each boot uses/,$p' terminal/build.sh
} > "$scratch/build-tail.sh"
timeout 10 bash "$scratch/build-tail.sh"
test ! -e "$OUT/shell-inodes.json"
test "$(cat "$OUT/shell-disk.bin")" = metadata
test "$(cat "$OUT/shell/part-000")" = shell
test "$(cat "$OUT/state/part-000")" = state
test "$(cat "$OUT/shell/count.json")" -eq 1
test "$(cat "$OUT/state/count.json")" -eq 1
version="$(cd "$OUT" && sha256sum explore.json tutorial-screen.json state/part-* state/count.json shell/part-* shell/count.json shell-disk.bin packs/index.json | sha256sum | cut -d ' ' -f 1)"
test "$(cat "$OUT/version.txt")" = "$version"
printf '%s\n' 'Snapshot builds overlapped, the quiet marker waited for every check, and both snapshots entered the version hash.'
