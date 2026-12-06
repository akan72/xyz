# DEMO: a 32-bit Linux with my dotfiles installed, for v86 to run in the
# visitor's browser (site/pages/terminal.astro). terminal/build.sh builds it.
#
# The image is a public download, so everything in it comes from public
# sources: Debian's and Alpine's packages, the dotfiles repo at a pinned
# commit, and what assimilate.sh and the Neovim lockfile pin. Nothing is
# copied from the machine that builds it, so no keys, tokens or logins can
# end up inside. The base images are pinned by digest, the dotfiles are
# fetched without their history, and build.sh scans the finished image for
# secrets before converting it.
#
# Why two distributions: v86 emulates a 32-bit x86 PC. Alpine's 32-bit
# Neovim segfaults with these dotfiles (LuaJIT's garbage collector under
# musl, with lualine and bufferline both loaded; Alpine 3.21 to edge, upstream
# and OpenResty LuaJIT alike), while Debian's runs them. Debian no longer
# builds 32-bit kernels, so the kernel comes from Alpine.
ARG DOTFILES_SHA=e4193e0214b37d8ac661b98d009effb4c900c982

# Alpine's small "virt" kernel, with an initramfs that mounts the root
# filesystem v86 serves over 9p
FROM docker.io/i386/alpine:edge@sha256:a0898f260f7678955fbc504f2e9352ba3d03c166535ae4fa28077bbf539b3888 AS kernel
RUN apk add --no-cache linux-virt mkinitfs \
 && mkinitfs -F "base virtio 9p" "$(cat /usr/share/kernel/virt/kernel.release)" \
 && mkdir /out && cp /boot/vmlinuz-virt /boot/initramfs-virt /out/ && cp -a /lib/modules /out/modules

FROM docker.io/i386/debian:sid@sha256:f13b640033e33cbd569a0440b1b4adf63f3f0ddb9c4b6accec6d4dafef75fec2
ENV DEBIAN_FRONTEND=noninteractive

# What the dotfiles use. assimilate.sh downloads x86_64 builds of nvim and
# delta on Linux, which can't run here, so nvim comes from Debian (the same
# 0.12.4 it pins) and delta is skipped. busybox is the init.
RUN apt-get update -qq \
 && apt-get install -y -qq --no-install-recommends \
        zsh tmux neovim git ripgrep fzf fd-find less curl ca-certificates \
        busybox kmod login procps ncurses-bin > /dev/null \
 && rm -rf /var/lib/apt/lists/*

COPY --from=kernel /out/vmlinuz-virt /out/initramfs-virt /boot/
COPY --from=kernel /out/modules /usr/lib/modules

# The visitor's account. No password: the console logs it in, and there's no
# network to log in from.
RUN useradd -m -s /bin/zsh -c Visitor visitor

# busybox init mounts what's needed, then logs the visitor in on the virtio
# console (hvc0), which also tells the VM the browser terminal's size.
# v86-clock keeps the time right after a visitor's browser restores the VM.
COPY inittab /etc/inittab
COPY v86-boot v86-clock /etc/
RUN busybox --list | grep -qx init && ln -sf /usr/bin/busybox /usr/sbin/init && chmod +x /etc/v86-boot /etc/v86-clock

# UTF-8 for the prompt's arrow, and no network in the VM: don't let
# oh-my-zsh offer an update it can't fetch. 9p reports other inode numbers
# and no sub-second times, so git would reread every file in a checkout
# (over the network, in the browser) to see if it changed; compare only
# sizes and whole-second mtimes. System-wide, so ~/.gitconfig is untouched.
RUN printf "%s\n" "export LANG=C.UTF-8" >> /etc/zsh/zshenv \
 && printf "%s\n" "zstyle ':omz:update' mode disabled" >> /etc/zsh/zshrc \
 && git config --system core.checkStat minimal \
 && git config --system core.trustctime false
COPY motd /etc/motd

USER visitor
WORKDIR /home/visitor
# Only the pinned commit, like assimilate.sh fetches its plugins: the repo's
# history (and anything ever committed then removed) stays out of the image
ARG DOTFILES_SHA
RUN git init -q dotfiles \
 && git -C dotfiles remote add origin https://github.com/akan72/dotfiles.git \
 && git -C dotfiles fetch -q --depth 1 origin "$DOTFILES_SHA" \
 && git -C dotfiles checkout -q "$DOTFILES_SHA"

# assimilate.sh, unchanged. An existing ~/.cargo skips its rustup install,
# which would download a whole Rust toolchain. Mason's language servers have
# no 32-bit builds, so it installs none.
RUN mkdir .cargo \
 && { ./dotfiles/assimilate.sh > /tmp/assimilate.log 2>&1 || { tail -40 /tmp/assimilate.log; exit 1; }; } \
 && grep -E "^> |WARN" /tmp/assimilate.log; rmdir .cargo

# Neovim starts with the dotfiles here, or the build stops
RUN nvim --headless +qa

USER root
RUN rm -rf /home/visitor/.cache/* /tmp/* /var/cache/apt/*
