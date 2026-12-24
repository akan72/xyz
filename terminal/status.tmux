set -gF @terminal-status-left '#{status-left}'
set -gF @terminal-status-right '#{status-right}'
set -g status-left ''
set -g status-right ''
bind r {
    refresh-client
    bind r refresh-client
    run-shell -b -d 10 -C 'set -gF status-left "##{@terminal-status-left}" ; set -gF status-right "##{@terminal-status-right}" ; set -gu @terminal-status-left ; set -gu @terminal-status-right'
}
