# DEMO: a 32-bit Linux with my dotfiles installed, for v86 to run in the
# visitor's browser (site/pages/terminal.astro). terminal/build.sh builds it.
#
# The image is a public download, so everything in it comes from public
# sources: Linux, Debian packages, selected dotfiles at a pinned
# commit, and their pinned plugins. Nothing is
# copied from the machine that builds it, so no keys, tokens or logins can
# end up inside. The base images are pinned by digest, the dotfiles are
# fetched without their history, and build.sh scans the finished image for
# secrets before converting it.
#
ARG DOTFILES_SHA=48823e03827b03e984c59ba0ce5505796fa480ae

# Verify Debian snapshots with a pinned CA bundle before apt installs its own.
FROM docker.io/i386/alpine:3.21@sha256:449eb90298431f861ca7ff87f692ec8383f587ba7f6eaee66f4d4edf11386355 AS certs
FROM docker.io/i386/debian:sid@sha256:f13b640033e33cbd569a0440b1b4adf63f3f0ddb9c4b6accec6d4dafef75fec2 AS guest-base

# The kernel and all loaded drivers travel with every saved machine. Build
# just the virtual PC, with built-in virtio console, RTC and 9p root support.
FROM --platform=$BUILDPLATFORM docker.io/library/debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS kernel
RUN --mount=type=bind,from=certs,source=/etc/ssl/certs/ca-certificates.crt,target=/run/build-ca.pem \
    rm /etc/apt/sources.list.d/debian.sources \
 && echo 'deb https://snapshot.debian.org/archive/debian/20261224T000000Z trixie main' > /etc/apt/sources.list \
 && apt-get -o Acquire::https::CaInfo=/run/build-ca.pem -o Acquire::Check-Valid-Until=false -o Acquire::Retries=5 update --error-on=any \
 && apt-get -o Acquire::https::CaInfo=/run/build-ca.pem -o Acquire::Retries=5 install -y --no-install-recommends \
        build-essential patch bc bison flex libelf-dev libssl-dev xz-utils gcc-i686-linux-gnu libc6-dev-i386-cross
ADD --checksum=sha256:392e4f76ff9c70efabf4dc6d35ed340934b8b8c58e1c02fe8e19c53d842d37d5 https://cdn.kernel.org/pub/linux/kernel/v6.x/linux-6.12.123.tar.xz /linux.tar.xz
WORKDIR /linux
RUN --network=none tar -xf /linux.tar.xz --strip-components=1
# Keep Unix sockets and virtio 9p. Without IPv4 the request socket
# object would reference __reqsk_free from the disabled TCP stack.
COPY trim-9p.patch offline-net.patch /tmp/
RUN --network=none patch -p1 --fuzz=0 < /tmp/trim-9p.patch \
 && patch -p1 --fuzz=0 < /tmp/offline-net.patch
COPY linux.config .config
ENV ARCH=i386 CROSS_COMPILE=i686-linux-gnu- KBUILD_BUILD_USER=terminal KBUILD_BUILD_HOST=xyz KBUILD_BUILD_TIMESTAMP="2026-01-01 00:00:00 UTC"
RUN --network=none make olddefconfig && make -j"$(nproc)" bzImage

# Build a resident clock synchronizer with the same cross compiler.
COPY v86-clock.c .
RUN --network=none i686-linux-gnu-gcc -Os -fstack-protector-strong -D_FORTIFY_SOURCE=2 \
        -D_TIME_BITS=64 -D_FILE_OFFSET_BITS=64 -Wl,-z,relro,-z,now \
        -Wall -Wextra -Werror -s v86-clock.c -o /v86-clock

# Neovim comes from Debian: upstream's Linux build is x86_64.
# Resolve against the guest's installed packages, but use native apt for downloads.
FROM --platform=$BUILDPLATFORM docker.io/library/debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS guest-packages
COPY --from=guest-base /etc/apt/sources.list.d/debian.sources /etc/apt/sources.list.d/debian.sources
RUN --mount=type=bind,from=certs,source=/etc/ssl/certs/ca-certificates.crt,target=/run/build-ca.pem \
    --mount=type=bind,from=guest-base,source=/var/lib/dpkg/status,target=/run/guest-dpkg/status \
    sed -i 's|^URIs: http://deb.debian.org/debian$|URIs: https://snapshot.debian.org/archive/debian/20261104T212339Z|' /etc/apt/sources.list.d/debian.sources \
 && rm -f /etc/apt/apt.conf.d/docker-clean \
 && apt-get -o APT::Architecture=i386 -o Acquire::https::CaInfo=/run/build-ca.pem \
        -o Acquire::Check-Valid-Until=false -o Acquire::Retries=5 update --error-on=any \
 && apt-get -o APT::Architecture=i386 -o Acquire::https::CaInfo=/run/build-ca.pem \
        -o Acquire::Check-Valid-Until=false -o Acquire::Retries=5 \
        -o Dir::State::status=/run/guest-dpkg/status install --download-only -y --no-install-recommends \
        zsh tmux neovim git ripgrep fzf fd-find less curl ca-certificates \
        busybox login procps ncurses-bin

# Git and Neovim's plugin installer use network sockets too.
FROM --platform=$BUILDPLATFORM docker.io/library/debian:sid-slim@sha256:221cb1673dc474811ff69c5d40750ad1c7043b45df553072709a58328b6a156e AS dotfiles
RUN --mount=type=bind,from=certs,source=/etc/ssl/certs/ca-certificates.crt,target=/run/build-ca.pem \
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

COPY --from=kernel /linux/arch/x86/boot/bzImage /boot/vmlinuz
COPY --from=kernel /v86-clock /etc/v86-clock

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
COPY v86-boot /etc/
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
