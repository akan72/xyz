# Dotfiles terminal

`/terminal` starts a disposable 32-bit Linux VM in the visitor's browser. The
VM has neither an emulated NIC nor a network relay. The terminal renderer is
inside an opaque-origin sandboxed iframe; the Worker also applies a Content
Security Policy allowing downloads only from the public terminal asset path.
Stopping the terminal or leaving the page discards the guest's writes.

The /terminal?mode=shell link and builds without the explorer on /projects load a
separate one-pane snapshot when the build provides it. This starts in zsh
with the same dotfiles in tmux. Neovim and vimtutor are available on demand
and their first launch can take longer. The build checks the compact snapshot
offline before splitting it into shell parts. Both sets of parts must be
deployed with the matching pack index and version file. A build with no
shell manifest uses the original tutorial everywhere.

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
The guest filesystem ships in static chunks, with one copy of each file and
separate chunks for the first interactive prompt and the most-used tools. The VM
snapshot waits for the shell to accept a bracketed paste and run its first
command without retaining history, and leaves out freed boot pages. The parent
page downloads the public snapshot without credentials and transfers it to
the sandbox while the emulator loads. This lets the browser reuse the snapshot
across otherwise unrelated opaque-origin frames. The snapshot uses a 32 MiB
zstd window to compress repeated pages, and the browser prioritizes the frame
and both WebAssembly modules over the snapshot parts. The first guest file
read starts the startup pack download, so background jobs can wait for it
while the tutorial and shell respond. The generated
`public/terminal-assets/` directory is not checked in.

### Measuring the explorer

With the image assets built, serve the site through a local Worker so the
sandbox headers apply. In a Python environment with Playwright and Chromium,
run `python3 terminal/benchmark-explorer.py http://127.0.0.1:8787`. The
benchmark opens fresh contexts and times navigation through a file listing
and a typed printf command. It checks that the frame is opaque and that the
browser did not request any VM assets. It imposes no network throttling.
Use `python3 terminal/test_explore_files.py` to check the build-time allowlist.
