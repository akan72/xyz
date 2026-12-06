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
git config --file .gitconfig.local commit.gpgsign false
git config --file .gitconfig.local tag.gpgsign false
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
checkout_plugin https://github.com/tmux-plugins/tpm .tmux/plugins/tpm 7bdb7ca33c9cc6440a600202b50142f401b6fe21
checkout_plugin https://github.com/erikw/tmux-powerline .tmux/plugins/tmux-powerline 6079ace8d534a01d4d964b8b854b223f72edaf4b

# Mason has no 32-bit server builds. Keep the rest of the Neovim config.
sed -i '/  ensure_installed = {/,/^  },/c\  ensure_installed = {},' dotfiles/nvim/lua/config/plugins/lsp.lua
nvim --headless '+Lazy! restore' +qa
find .local/share/nvim -type d -name .git -prune -exec rm -rf {} +

git init -q dotfiles
git -C dotfiles add -- "${files[@]}"
git -C dotfiles -c user.name=Demo -c user.email=demo@example.invalid commit -qm 'Public demo dotfiles'
