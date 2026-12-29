# This offline theme only needs window names and the local clock. Render
# them in tmux so repainting the bar doesn't keep forking Bash on one CPU.
# Leave the checkout and the plugin configuration on disk unchanged.
set -g status-left ''
set -g status-right '#[fg=colour136,bg=colour235] %a  %Y-%m-%d  %H:%M '
set -g window-status-format '#[fg=colour255,bg=colour235] #I#F  #W '
set -g window-status-current-format '#[fg=colour235,bg=colour255] #I#F  #W #[fg=colour255,bg=colour235]'

# Send the zoom flag in the terminal title too. This remains observable
# even if the clock has already replaced the initial status on a slow phone.
set -g set-titles-string '#I:#W#F'
set -g set-titles on

# Keep the geometry stable and show plain text until the icon font loads.
set -g 'status-format[0]' '#[align=centre]#I:#W#F'
bind r {
    refresh-client
    bind r refresh-client
    run-shell -b -d 5 -C 'set -gu status-format'
}
