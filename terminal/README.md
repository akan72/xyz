# Dotfiles terminal

`/projects` and `/terminal` immediately start the same tmux session in a
disposable 32-bit Linux VM. Projects leaves keyboard focus on the page.
The dedicated terminal takes focus. Save-Data and reduced-data preferences
require the visitor to press Start on either page.

The VM has neither an emulated NIC nor a network relay. The terminal renderer is
inside an opaque-origin sandboxed iframe. The Worker also applies a Content
Security Policy allowing downloads only from the public terminal asset path.
Stopping the terminal or leaving the page discards the guest's writes.

`/terminal?mode=shell` loads a separate snapshot when available. It opens zsh directly on
the virtio console in `~/dotfiles`. Type `tmux` to start a multiplexer.
The shell gets 256 MiB of RAM and the three-pane tutorial gets 512 MiB.
Both use a pinned 32-bit Linux kernel
built for v86 with the console and 9p root driver built in. The guest
keeps the local socket support used by Neovim and its plugins.
The console uses virtio, so serial drivers and kernel logging are omitted.
No initramfs or kernel modules are needed. In direct zsh, Neovim and
vimtutor load on demand, so their first launch can take longer. The build checks the compact snapshot
offline before splitting it into shell parts. Both sets of parts must be
deployed with the matching emulator, disk images, RAM packs, file packs and version file.
A build with no shell manifest uses the original tutorial everywhere.

`/terminal?mode=explore` uses just-bash in a worker.
It operates on a disposable in-memory copy of the allowlisted public files
from the scanned guest. The explorer has no Linux kernel or host process bridge.
Pipes, basic editing, redirection, directory changes, grep and history work.
Interactive programs, zsh startup scripts, tmux and Neovim require one of the
Linux links. Changing modes starts a fresh session. The explorer has its own
opaque-origin frame with connect-src 'none'. It fetches neither a snapshot
nor a filesystem pack. Execution limits, a worker timeout and bounded output
keep expensive commands separate from the parent page.

In the demo, all three tmux panes start in `~/dotfiles`. The wider left pane runs Neovim's
original interactive tutorial, offline and without the demo's editor
configuration (as `vimtutor` does in a shell). On the right, the dotfiles'
Neovim shows `test.md` without its file tree above the focused zsh pane. When
the terminal is under 80 columns wide, as on a phone, the tutorial fills it.
Ctrl+A z shows the other panes. Running `nvim` opens the dotfiles' editor beside the
checkout's file tree. The tree's icons use Symbols Nerd Font Mono, cut down to
the glyphs the guest's files use and served with the MIT license included in
the Nerd Fonts release.

The guest installs a pinned, allowlisted snapshot of Alex's public shell, tmux,
Git and Neovim configuration with its plugins. No host home directory,
credentials, SSH config, shell history, or source checkout history enters the
image. Mason's language-server installs are disabled (no 32-bit builds).
The build scans the exported filesystem, with no network, before packaging it
and checks both the guest network interfaces and the Neovim theme while
replaying the saved VM state.

## Build locally

On Linux with Docker able to run `linux/386` containers, Node 22.18+, Python
with `zstandard` and `fonttools`, `zstd`, curl, unzip, make, patch, clang with
the wasm32 backend, and stable Rust with the `wasm32-unknown-unknown` target:

```sh
npm ci
terminal/build.sh
npm run build
worker-build --release
wrangler dev --local
```

Use the local Worker rather than the Astro server to check the iframe's
production security headers. CI caches the scanned files by terminal source
and dependency lockfile and deploys them through Workers Static Assets.

Both boots prime zsh with a bracketed paste. The shell disables read-ahead
at boot. The tutorial waits until the editors are ready before doing so.
A small patch to the pinned kernel lets the build's privileged `drop_caches`
request also unmap regular files on 9p. Linux can reclaim clean pages
while retaining private changes. Both boots trim the guest once, then
exercise resize, line editing and execution, leaving the command out of
history. The demo is saved at 116 columns by 36 rows to match the desktop
embed. Both focused shells use tmpfs for history, skip mailbox polling and check
spelling on command names only. The demo skips the OSC 7 working-directory
notification that would fork two subshells before each prompt. The browser
does not consume this notification. The guide's status line updates on editor
events with a once-a-minute fallback. This keeps the idle pane from polling
Git while the guest is handling its first keystrokes.

### Resuming a running tutorial

The builder compiles the pinned v86 CPU with a small page fault hook.
After checking the full image it pauses a real tmux refresh with its first
transmit descriptor outstanding. Four disposable restores trace physical
pages used by the kernel, console, tmux and zsh through the next prompt with
different input timing. Two more trace a switch to Vim and a phone resize.
The original checkpoint contains none of the profiling keystrokes.

The first download contains a little-endian length, a zstd-compressed byte
per 4 KiB page, and a compressed v86 state. Zero denotes resident or empty
RAM. Each other value selects a compressed pack in physical address order.
The build groups pages used by the clock, editor, phone resize and directory
listing, then groups the rest in the order the full replay touched them.
The CPU checks pages before caching a translation, including
JIT mappings. Physical page-table accesses and virtio DMA are covered too.
On a miss only the dedicated worker blocks, synchronously, until the saved
bytes are restored. Stopping the iframe terminates the worker. The first
9p request separately mounts the original inodes and modified file contents
from `tutorial-disk.bin`. The build replays the paged result and checks
that a command and the live tutor both respond.

The shell snapshot omits v86's inode table. A replay holds back the entire
9p filesystem until zsh completes a command. It then records the byte ranges
read by `ls` and the dynamic loader. The build saves those ranges alongside
the inode table in `shell-disk.bin`. The worker fetches it once, when Linux
first needs 9p. The device queues requests until it can restore the original
inode IDs, open file references and modified data. Only exact reads from
immutable storage hit this cache. All other ranges still have the complete
files in packs. The frame includes the prompt pack index entries and fetches
the full index on demand. The generated `public/terminal-assets/` directory
is not checked in.

The parent downloads up to three versioned snapshot parts at a time without
credentials. The page starts the first request in the head and hands it
to the launcher. Only the build fetches the firmware.
The sandbox transfers the assembled state to its dedicated
worker, which has already started preparing the CPU. The worker clears
only nonzero words in fresh RAM and restores the compressed v86 state.
Ghostty stays on the frame's main thread.

While Linux restores, the demo displays the saved session's opening screen.
The pack recorder captures wide and narrow tmux redraws with Ghostty.
Astro renders these as escaped text in the sandbox. Keyboard events queued
during loading go through Ghostty to the guest. A plain text burst goes to
zsh as a bracketed paste, with Enter delivered separately. At the first
desktop prompt the worker sends individual keys immediately. Subsequent
printable keys arriving less than 32 ms apart are grouped for at most
64 ms. Enter, editing, a pane change or a resize ends grouping. The worker
acknowledges the pending transmit buffer. Only subsequent printable output
from the live VM clears the loading view and signals readiness.
The tutorial initially shows a
simple tmux window label. After five seconds, tmux renders the window list and
clock with native formats and the theme's Powerline glyphs. The tmux title
also carries the zoom flag so phone input waits for Tutor focus even if
the status line changes before the resize finishes. This keeps
the two-second refresh without launching recurring shell jobs. The original
plugin settings remain in the guest's dotfiles.

### Measuring the Linux shell

Serve the built site with the local Worker so the sandbox headers apply.
Install Python Playwright and Chromium, then run

```sh
python3 terminal/benchmark-shell.py http://127.0.0.1:8787 --runs 5
```

Each run uses a fresh Chromium context with 20 Mbps throughput and 65 ms
latency by default. Times start at navigation. The first measurement waits
for printable guest output. The second includes typing a zsh `printf`
command at 12 ms per key and seeing the resulting marker in the guest
output stream. The benchmark reports any shell disk and pack requests before that result.
Use `--listing` to time the external `ls -1` command through the last file
in the listing. Use `--width 390` for a phone-sized viewport or change `--mbps` and
`--latency` to test other networks. Run without other CPU-heavy tasks.

To test a desktop demo, use `--demo projects` or `--demo terminal`. These
runs type during startup and record when typing began (`input`), when
Linux produced output (`ready`), when zsh printed the result (`command`)
and when the next prompt arrived (`prompt`). Add `--after-ready` to either
demo to wait for live Linux output before typing. Time still starts at navigation.
Projects receives focus from the test only after the demo starts on its own.

### Measuring the explorer

With the image assets built, serve the site through a local Worker so the
sandbox headers apply. In a Python environment with Playwright and Chromium,
run `python3 terminal/benchmark-explorer.py http://127.0.0.1:8787`. The
benchmark opens fresh contexts and times navigation through a file listing
and a typed printf command. It checks that the frame is opaque and that the
browser did not request any VM assets. It imposes no network throttling.
Use `python3 terminal/test_explore_files.py` to check the build-time allowlist.
