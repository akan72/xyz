#!/bin/sh

slot_park() {
    while read -r _ _ state _ < "/proc/$1/stat"; do
        case "$state" in
            T) printf '%s\n' "$1" > "$2/pid" && mkdir -- "$3"; return ;;
            Z|X) return 1 ;;
        esac
        sleep 1
    done
    return 1
}

slot_wait_for_idle() {
    sleep 5
    while activity=$(tmux display-message -p '#{client_activity}') &&
        [ -n "$activity" ] && [ "$(( $(date +%s) - activity ))" -lt 5 ]; do
        sleep 2
    done
}
