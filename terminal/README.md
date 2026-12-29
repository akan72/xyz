# Dotfiles terminal

`/terminal` starts a disposable 32-bit Linux VM in the visitor's browser. The
VM has neither an emulated NIC nor a network relay. The terminal renderer is
inside an opaque-origin sandboxed iframe; the Worker also applies a Content
Security Policy allowing downloads only from the public terminal asset path.
Stopping the terminal or leaving the page discards the guest's writes.

The /terminal?mode=shell link and builds without the explorer on /projects load a
separate snapshot when the build provides it. It opens zsh directly on
the virtio console in `~/dotfiles`. Type `tmux` to start a multiplexer.
The shell gets 256 MiB of RAM and the three-pane tutorial gets 512 MiB.
Both use a pinned 32-bit Linux kernel
built for v86 with the console and 9p root driver built in. Unix sockets
work inside the VM. There is no IP stack, including TCP on localhost.
The console uses virtio, so serial drivers and kernel logging are omitted.
No initramfs or kernel modules are needed. Neovim and vimtutor load on
demand, so their first launch can take longer. The build checks the compact snapshot
offline before splitting it into shell parts. Both sets of parts must be
deployed with the matching `shell-disk.bin`, pack index and version file.
A build with no shell manifest uses the original tutorial everywhere.

The Projects preview and /terminal?mode=explore use just-bash in a worker.
They operate on a disposable in-memory copy of the allowlisted public files
from the scanned guest. The explorer has no Linux kernel or host process bridge.
Pipes, basic editing, redirection, directory changes, grep and history work.
Interactive programs, zsh startup scripts, tmux and Neovim require one of the
Linux links. Changing modes starts a fresh session. The explorer has its own
opaque-origin frame with connect-src 'none'. It fetches neither a snapshot
nor a filesystem pack. Execution limits, a worker timeout and bounded output
keep expensive commands separate from the parent page.

On /terminal, all three tmux panes start in `~/dotfiles`. The wider left pane runs Neovim's
original interactive tutorial, offline and without the demo's editor
configuration (as `vimtutor` does in a shell). On the right, the dotfiles'
Neovim shows `test.md` without its file tree above the focused zsh pane. When
the terminal is under 80 columns wide, as on a phone, the tutorial fills it;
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
with `zstandard` and `fonttools`, `zstd`, curl and unzip:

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

The shell boot sets read-ahead to zero and primes zsh with a bracketed paste.
A small patch to the pinned kernel lets the build's privileged `drop_caches`
request also unmap regular files on 9p. Linux can reclaim clean pages
while retaining private changes. The tutorial never requests this trim.
The builder resizes the console and exercises line editing and execution
again, leaving the command out of history. The direct shell keeps its
session history on tmpfs, skips mailbox polling and checks spelling on
command names only. The tutorial keeps its usual shell settings.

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
credentials. For a single-part shell, the page starts the request in the
head and hands it to the launcher. Save-Data and reduced-data preferences
still require an explicit start. Only the build fetches the firmware.
The sandbox transfers the assembled state to its dedicated
worker, which has already started preparing the CPU. The worker clears
only nonzero words in fresh RAM and restores the compressed v86 state.
Ghostty stays on the frame's main thread. The tutorial initially shows a
simple tmux window label. After five seconds, tmux renders the window list and
clock with native formats and the theme's Powerline glyphs. This keeps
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

### Measuring the explorer

With the image assets built, serve the site through a local Worker so the
sandbox headers apply. In a Python environment with Playwright and Chromium,
run `python3 terminal/benchmark-explorer.py http://127.0.0.1:8787`. The
benchmark opens fresh contexts and times navigation through a file listing
and a typed printf command. It checks that the frame is opaque and that the
browser did not request any VM assets. It imposes no network throttling.
Use `python3 terminal/test_explore_files.py` to check the build-time allowlist.
