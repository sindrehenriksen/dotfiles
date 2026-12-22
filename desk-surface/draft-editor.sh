#!/usr/bin/env bash
# $VISUAL of a Claude Code session in a desk terminal (.shellrc, __claude-run).
# Ctrl+G hands the editor a file with the whole unsent draft, every row and
# each folded paste in full, and takes back what the file then holds. The
# desk's server uses that to read a draft before a restart and to put it back
# after (server.mjs, draftOrder): it leaves an order for this terminal,
# <state dir>/orders/<desk id>, right before it presses the key. The first
# line of the order says which:
#   read    the file is copied to <order>.done
#   write   the rest of the order becomes the file, and <order>.done says so
# The order is taken by renaming it, so it is done once or, withdrawn, not at
# all. Only Claude Code's own prompt file counts: a commit message a session's
# shell command opens is never read or written for an order.
#
# Without an order this is the owner's own editor, on whatever was asked.
set -u

file=""
[ "$#" -gt 0 ] && file="${!#}"
case "${file##*/}" in
    claude-prompt-*.md)
        order="${DESK_SURFACE_HOOKS:-/nonexistent/hooks}"
        order="${order%/*}/orders/${DESK_SURFACE_ID:-}"
        if [ -n "${DESK_SURFACE_ID:-}" ] && [ -f "$order" ] && [ -O "$order" ] && command mv -f "$order" "$order.taken" 2> /dev/null; then
            umask 077
            IFS= read -r what < "$order.taken"
            case "$what" in
                read) cp "$file" "$order.part" ;;
                write) tail -n +2 "$order.taken" > "$file" && : > "$order.part" ;;
            esac && command mv -f "$order.part" "$order.done"
            rm -f "$order.taken"
            exit 0
        fi
        ;;
esac

# As it was before .shellrc put this script in its place: for the editor and
# for whatever the editor itself starts. Never this script again.
case "${__DESK_OWNER_VISUAL:-}" in
    "" | */draft-editor.sh) unset VISUAL ;;
    *) export VISUAL="$__DESK_OWNER_VISUAL" ;;
esac
unset __DESK_OWNER_VISUAL
eval "exec ${VISUAL:-${EDITOR:-vi}} \"\$@\""
