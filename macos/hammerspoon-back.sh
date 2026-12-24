#!/bin/bash
# Starts Hammerspoon again after a crash, and only then: quitting it leaves no
# crash report. Run every 30 seconds by com.local.HammerspoonBack.plist.
#
#   hammerspoon-back.sh            one check
#   hammerspoon-back.sh install    link the launch agent and load it
#   hammerspoon-back.sh remove     unload it and unlink
#
# The agent only watches and asks `open`, which never starts a second copy.
# Owning the process would, beside the one the login item starts.
set -eu

label=com.local.HammerspoonBack
agent="$HOME/Library/LaunchAgents/$label.plist"

case "${1:-}" in
install)
    mkdir -p "$HOME/Library/LaunchAgents"
    ln -sfn "$HOME/dotfiles/macos/$label.plist" "$agent"
    launchctl print "gui/$(id -u)/$label" > /dev/null 2>&1 ||
        launchctl bootstrap "gui/$(id -u)" "$agent"
    ;;
remove)
    launchctl bootout "gui/$(id -u)/$label" || true
    rm -f "$agent" "$HOME/.local/state/hammerspoon-back/seen"
    ;;
"")
    state="$HOME/.local/state/hammerspoon-back"
    seen="$state/seen"          # touched while it runs
    starts="$state/starts.log"  # a line per start made here
    mkdir -p "$state"
    # With nothing seen yet, a report cannot be told from an old one.
    if pgrep -x Hammerspoon > /dev/null || [ ! -e "$seen" ]; then
        touch "$seen"
        exit 0
    fi
    # One start in five minutes, so a crash loop does not spin.
    [ -z "$(find "$starts" -mmin -5 2> /dev/null)" ] || exit 0
    for report in "$HOME/Library/Logs/DiagnosticReports"/Hammerspoon-*.ips; do
        [ "$report" -nt "$seen" ] || continue
        printf '%s %s\n' "$(date '+%F %T')" "${report##*/}" >> "$starts"
        # -g: in the background. The report is used up only by a start that
        # went through.
        if open -g -a Hammerspoon 2>> "$starts"; then
            touch "$seen"
        else
            echo "  open failed" >> "$starts"
        fi
        exit 0
    done
    ;;
*)
    echo "usage: hammerspoon-back.sh [install|remove]" >&2
    exit 2
    ;;
esac
