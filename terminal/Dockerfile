# DEMO: a 32-bit Linux with my dotfiles installed, for v86 to run in the
# visitor's browser (site/pages/terminal.astro). terminal/build.sh builds it.
#
# The image is a public download, so everything in it comes from public
# sources: Debian's and Alpine's packages, selected dotfiles at a pinned
# commit, and their pinned plugins. Nothing is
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
ARG DOTFILES_SHA=67fdab9ef6b6121eb7f9e2836085c0faba0bf80f

# Alpine's small "virt" kernel, with an initramfs that mounts the root
# filesystem v86 serves over 9p
FROM docker.io/i386/alpine:3.21@sha256:449eb90298431f861ca7ff87f692ec8383f587ba7f6eaee66f4d4edf11386355 AS kernel
RUN apk add --no-cache linux-virt mkinitfs \
 && mkinitfs -F "base virtio 9p" "$(cat /usr/share/kernel/virt/kernel.release)" \
 && mkdir /out && cp /boot/vmlinuz-virt /boot/initramfs-virt /out/ && cp -a /lib/modules /out/modules

FROM docker.io/i386/debian:sid@sha256:f13b640033e33cbd569a0440b1b4adf63f3f0ddb9c4b6accec6d4dafef75fec2 AS guest-base

# Neovim comes from Debian: upstream's Linux build is x86_64.
# Resolve against the guest's installed packages, but use native apt for downloads.
FROM --platform=$BUILDPLATFORM docker.io/library/debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS guest-packages
COPY --from=guest-base /etc/apt/sources.list.d/debian.sources /etc/apt/sources.list.d/debian.sources
RUN --mount=type=bind,from=kernel,source=/etc/ssl/certs/ca-certificates.crt,target=/run/build-ca.pem \
    --mount=type=bind,from=guest-base,source=/var/lib/dpkg/status,target=/run/guest-dpkg/status \
    sed -i 's|^URIs: http://deb.debian.org/debian$|URIs: https://snapshot.debian.org/archive/debian/20261104T212339Z|' /etc/apt/sources.list.d/debian.sources \
 && rm -f /etc/apt/apt.conf.d/docker-clean \
 && apt-get -o APT::Architecture=i386 -o Acquire::https::CaInfo=/run/build-ca.pem \
        -o Acquire::Check-Valid-Until=false -o Acquire::Retries=5 update --error-on=any \
 && apt-get -o APT::Architecture=i386 -o Acquire::https::CaInfo=/run/build-ca.pem \
        -o Acquire::Check-Valid-Until=false -o Acquire::Retries=5 \
        -o Dir::State::status=/run/guest-dpkg/status install --download-only -y --no-install-recommends \
        zsh tmux neovim git ripgrep fzf fd-find less curl ca-certificates \
        busybox kmod login procps ncurses-bin

# Git and Neovim's plugin installer use network sockets too.
FROM --platform=$BUILDPLATFORM docker.io/library/debian:sid-slim@sha256:221cb1673dc474811ff69c5d40750ad1c7043b45df553072709a58328b6a156e AS dotfiles
RUN --mount=type=bind,from=kernel,source=/etc/ssl/certs/ca-certificates.crt,target=/run/build-ca.pem \
    sed -i 's|^URIs: http://deb.debian.org/debian$|URIs: https://snapshot.debian.org/archive/debian/20261123T000000Z|' /etc/apt/sources.list.d/debian.sources \
 && apt-get -o Acquire::https::CaInfo=/run/build-ca.pem \
        -o Acquire::Check-Valid-Until=false -o Acquire::Retries=5 update --error-on=any \
 && apt-get -o Acquire::https::CaInfo=/run/build-ca.pem \
        -o Acquire::Check-Valid-Until=false -o Acquire::Retries=5 install -y --no-install-recommends ca-certificates git neovim \
 && install -d -m 0700 -o 1000 -g 1000 /home/visitor
ENV HOME=/home/visitor
USER 1000:1000
WORKDIR /home/visitor
ARG DOTFILES_SHA
COPY --chown=1000:1000 test.md /home/visitor/dotfiles/test.md
RUN --mount=type=bind,source=install-dotfiles.sh,target=/run/install-dotfiles.sh \
    bash /run/install-dotfiles.sh "$DOTFILES_SHA" \
 && rm -rf .cache .local/state

FROM guest-base
ENV DEBIAN_FRONTEND=noninteractive
RUN --network=none --mount=type=bind,from=guest-packages,source=/var/cache/apt/archives,target=/debs \
    dpkg --unpack /debs/*.deb && dpkg --configure -a

COPY --from=kernel /out/vmlinuz-virt /out/initramfs-virt /boot/
COPY --from=kernel /out/modules /usr/lib/modules

# The visitor's password is locked; the console logs in automatically.
RUN --network=none printf '%s\n' 'visitor:x:1000:1000:Visitor:/home/visitor:/bin/zsh' >> /etc/passwd \
 && printf '%s\n' 'visitor:x:1000:' >> /etc/group \
 && printf '%s\n' 'visitor:!::0:99999:7:::' >> /etc/shadow \
 && install -d -m 0700 -o 1000 -g 1000 /home/visitor \
 && cp -a /etc/skel/. /home/visitor/ \
 && chown -R 1000:1000 /home/visitor

# busybox init mounts what's needed, then logs the visitor in on the virtio
# console (hvc0), which also tells the VM the browser terminal's size.
# v86-clock keeps the time right after a visitor's browser restores the VM.
COPY inittab /etc/inittab
COPY v86-boot v86-clock /etc/
RUN --network=none busybox --list | grep -qx init && ln -sf /usr/bin/busybox /usr/sbin/init && chmod +x /etc/v86-boot /etc/v86-clock

# UTF-8 for the prompt's arrow, and no network in the VM: don't let
# oh-my-zsh offer an update it can't fetch. 9p reports other inode numbers
# and no sub-second times, so git would reread every file in a checkout
# (over the network, in the browser) to see if it changed; compare only
# sizes and whole-second mtimes. System-wide, so ~/.gitconfig is untouched.
RUN --network=none printf "%s\n" "export LANG=C.UTF-8 COLORTERM=truecolor" >> /etc/zsh/zshenv \
 && printf "%s\n" "zstyle ':omz:update' mode disabled" 'ZSH_COMPDUMP="$HOME/.zcompdump-demo"' >> /etc/zsh/zshrc \
 && git config --system core.checkStat minimal \
 && git config --system core.trustctime false
COPY motd /etc/motd
COPY --chmod=0755 nvim /usr/local/bin/nvim
COPY nvim-preload.lua /usr/local/share/nvim-preload.lua
COPY demo.tmux slots.sh status.tmux /usr/local/share/
COPY --chmod=0755 vimtutor /usr/local/bin/vimtutor

COPY --from=dotfiles --chown=1000:1000 /home/visitor/ /home/visitor/
COPY --chown=1000:1000 zlogin /home/visitor/.zlogin
USER visitor
WORKDIR /home/visitor
RUN --network=none chmod 0700 . && zsh -lic :

USER root
RUN --network=none rm -rf /home/visitor/.cache /home/visitor/.local/state /tmp/* /var/cache/apt/*
