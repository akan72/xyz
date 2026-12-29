#!/usr/bin/env bash
set -euo pipefail

fetch_commit() {
    git init -q "$2"
    git -C "$2" fetch -q --depth 1 "$1" "$3"
}

source_repo=$(mktemp -d)
trap 'rm -rf "$source_repo"' EXIT
fetch_commit https://github.com/akan72/dotfiles.git "$source_repo" "$1"

mkdir -p dotfiles .config/tmux-powerline
files=(README.md bashrc bash_profile shared.sh zshrc gitconfig tmux.conf tmux-powerline nvim)
if git -C "$source_repo" ls-tree -r FETCH_HEAD -- "${files[@]}" | awk '$1 != "100644" && $1 != "100755" { bad=1 } END { exit !bad }'; then
    echo "Expected only regular files in the dotfiles allowlist" >&2
    exit 1
fi
git -C "$source_repo" archive FETCH_HEAD "${files[@]}" | tar -xf - -C dotfiles

ln -sf dotfiles/bashrc .bashrc
ln -sf dotfiles/bash_profile .bash_profile
ln -sf dotfiles/shared.sh .shared.sh
ln -sf dotfiles/zshrc .zshrc
ln -sf dotfiles/gitconfig .gitconfig
git config --file .gitconfig.local user.name Demo
git config --file .gitconfig.local user.email demo@example.invalid
git config --file .gitconfig.local user.username demo
git config --file .gitconfig.local commit.gpgsign false
git config --file .gitconfig.local tag.gpgsign false
git config --file .gitconfig.local core.pager cat
git config --file .gitconfig.local interactive.diffFilter cat
ln -sf dotfiles/tmux.conf .tmux.conf
ln -s ../dotfiles/nvim .config/nvim
ln -s ../../dotfiles/tmux-powerline/config.sh .config/tmux-powerline/config.sh
ln -s ../../dotfiles/tmux-powerline/themes .config/tmux-powerline/themes
mkdir -p backups/vim_backups

checkout_plugin() {
    fetch_commit "$@"
    git -C "$2" checkout -q FETCH_HEAD
    rm -rf "$2/.git"
}

checkout_plugin https://github.com/ohmyzsh/ohmyzsh .oh-my-zsh e7aa0c56e68348afefdd6af4c5bdb314a2bd6640
sed -i "/^PROMPT+=' \$(git_prompt_info)'$/d" .oh-my-zsh/themes/robbyrussell.zsh-theme
grep -q git_prompt_info .oh-my-zsh/themes/robbyrussell.zsh-theme && { echo "robbyrussell still shows Git" >&2; exit 1; }
checkout_plugin https://github.com/tmux-plugins/tpm .tmux/plugins/tpm 7bdb7ca33c9cc6440a600202b50142f401b6fe21
checkout_plugin https://github.com/erikw/tmux-powerline .tmux/plugins/tmux-powerline 6079ace8d534a01d4d964b8b854b223f72edaf4b
# Pin lazy.nvim by commit SHA so plugins.lua never clones a mutable tag.
checkout_plugin https://github.com/folke/lazy.nvim .local/share/nvim/lazy/lazy.nvim 85c7ff3711b730b4030d03144f6db6375044ae82

# Keep the guest locale valid (en_US.UTF-8 is not generated in the 32-bit image).
sed -i "s/^export LANG='en_US\\.UTF-8'$/export LANG='C.UTF-8'/" dotfiles/shared.sh
# Disable offline-noisy tmux-powerline segments (network/spotify/battery probes).
# Git is the heaviest binary the restored terminal would load before its
# prompt, so leave the branch out of the tmux status and the zsh prompt;
# git and gl still work when typed.
sed -i -E 's/^(\t+)"(vcs_branch|now_playing|battery|weather) /\1#"\2 /' dotfiles/tmux-powerline/themes/theme.sh
# Keep the tree narrow in the browser's small panes.
sed -i '/-- Turn on adaptive size/d; s/adaptive_size = true/width = function() return math.min(22, math.floor(vim.o.columns \/ 2)) end/' \
    dotfiles/nvim/lua/config/plugins/nvim-tree.lua
# The guide has a live status line. Keep its event-driven refreshes, but
# avoid waking Lua and scanning Git every second in a background pane.
sed -i '/^    options = {$/a\        refresh = vim.env.NVIM_NOTTYFAST == "1" and { statusline = 60000 } or nil,' \
    dotfiles/nvim/lua/config/plugins/lualine.lua
# Mason has no 32-bit server builds, and the offline guest has no C compiler for treesitter.
sed -i '/  ensure_installed = {/,/^  },/c\  ensure_installed = {},' dotfiles/nvim/lua/config/plugins/lsp.lua
sed -i '/\tensure_installed = {/,/^\t},/c\\tensure_installed = {},' dotfiles/nvim/lua/config/plugins/nvim-treesitter.lua
sed -i 's/auto_install = true/auto_install = false/' dotfiles/nvim/lua/config/plugins/nvim-treesitter.lua
sed -i "/pcall(vim.cmd, 'MasonUpdate')/d" dotfiles/nvim/lua/config/plugins.lua
sed -i "/nvim-treesitter\\.install/d; /ts_update()/d" dotfiles/nvim/lua/config/plugins.lua
# The guest has neither Node.js nor the preview server binary.
sed -i '/"iamcco\/markdown-preview\.nvim",/a\        enabled = false,' dotfiles/nvim/lua/config/plugins.lua
sed -i 's/^vim.lsp.enable({"lua_ls"})$/if vim.fn.executable("lua-language-server") == 1 then vim.lsp.enable({"lua_ls"}) end/' \
    dotfiles/nvim/lua/config/plugins/lsp.lua
nvim --headless '+Lazy! restore' +qa
# Keep GitGutter's mappings and idle refresh without running Git on buffer entry.
sed -i '/^function! s:on_bufenter()/,/^endfunction/d; s/autocmd BufEnter \* call s:on_bufenter()/autocmd BufEnter * call gitgutter#setup_maps()/; /autocmd TabEnter \* let t:gitgutter_didtabenter = 1/d' \
    .local/share/nvim/lazy/vim-gitgutter/plugin/gitgutter.vim
# Neovim 0.12 passes a list of nodes for each query capture, including single captures.
sed -i -E 's/\(TSNode\|nil\)\[\]/table<integer, TSNode[]>/; s/local node = match\[(pred\[2\]|capture_id|id)\]/local node = (match[\1] or {})[1]/' \
    .local/share/nvim/lazy/nvim-treesitter/lua/nvim-treesitter/query_predicates.lua
find .local/share/nvim -type d -name .git -prune -exec rm -rf {} +

git init -q dotfiles
git -C dotfiles add -- "${files[@]}" test.md
git -C dotfiles -c user.name=Demo -c user.email=demo@example.invalid commit -qm 'Public demo dotfiles'
