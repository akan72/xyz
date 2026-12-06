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
ARG DOTFILES_SHA=e4193e0214b37d8ac661b98d009effb4c900c982

# Alpine's small "virt" kernel, with an initramfs that mounts the root
# filesystem v86 serves over 9p
FROM docker.io/i386/alpine:edge@sha256:a0898f260f7678955fbc504f2e9352ba3d03c166535ae4fa28077bbf539b3888 AS kernel
RUN apk add --no-cache linux-virt mkinitfs \
 && mkinitfs -F "base virtio 9p" "$(cat /usr/share/kernel/virt/kernel.release)" \
 && mkdir /out && cp /boot/vmlinuz-virt /boot/initramfs-virt /out/ && cp -a /lib/modules /out/modules

FROM docker.io/i386/debian:sid@sha256:f13b640033e33cbd569a0440b1b4adf63f3f0ddb9c4b6accec6d4dafef75fec2
ENV DEBIAN_FRONTEND=noninteractive

# Neovim comes from Debian: upstream's Linux build is x86_64.
# Borrow the pinned Alpine stage's CA bundle until Debian installs its own.
RUN --mount=type=bind,from=kernel,source=/etc/ssl/certs/ca-certificates.crt,target=/run/build-ca.pem \
    sed -i 's|^URIs: http://deb.debian.org/|URIs: https://deb.debian.org/|' /etc/apt/sources.list.d/debian.sources \
 && apt-get -o Acquire::https::CaInfo=/run/build-ca.pem update --error-on=any \
 && apt-get -o Acquire::https::CaInfo=/run/build-ca.pem install -y -qq --no-install-recommends \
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
# The guest already knows the terminal supports truecolor and has a dark
# background; do not wait for a background probe on the emulated console.
RUN printf "%s\n" "export LANG=C.UTF-8 COLORTERM=truecolor NVIM_NOTTYFAST=1" >> /etc/zsh/zshenv \
 && printf "%s\n" "zstyle ':omz:update' mode disabled" 'ZSH_COMPDUMP="$HOME/.zcompdump-demo"' 'export GIT_PAGER=cat' >> /etc/zsh/zshrc \
 && git config --system core.checkStat minimal \
 && git config --system core.trustctime false
COPY motd /etc/motd

USER visitor
WORKDIR /home/visitor
ARG DOTFILES_SHA
COPY install-dotfiles.sh /usr/local/bin/install-dotfiles
RUN bash /usr/local/bin/install-dotfiles "$DOTFILES_SHA" && zsh -lic :

USER root
RUN rm -rf /home/visitor/.cache /home/visitor/.local/state /tmp/* /var/cache/apt/* /usr/local/bin/install-dotfiles
