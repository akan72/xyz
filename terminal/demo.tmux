# Fit the demo to the browser. A wide window keeps the tutorial at 65%; a
# narrow one (a phone) zooms the tutorial until the window widens again, then
# gives the focus back. Ctrl+A z still toggles the zoom by hand.
set-hook -w window-resized {
    if -F '#{e|<:#{window_width},80}' {
        if -F '#{==:#{window_zoomed_flag},0}' { resize-pane -t :.0 -x 65% }
        if -F '#{==:#{@demo-narrow},}' {
            set -w @demo-narrow 1
            if -F '#{==:#{window_zoomed_flag},0}' {
                set -wF @demo-return '#{pane_id}'
                resize-pane -Z -t :.0
            }
        }
    } {
        set -wu @demo-narrow
        if -F '#{!=:#{@demo-return},}' {
            if -F '#{window_zoomed_flag}' { resize-pane -Z }
            run -C 'select-pane -t "#{@demo-return}" ; set -wu @demo-return'
        }
        if -F '#{==:#{window_zoomed_flag},0}' { resize-pane -t :.0 -x 65% }
    }
}
