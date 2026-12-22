#!/usr/bin/env bash
# UserPromptSubmit hook: when a message names `[Image #N]` and no picture
# came with it, tells the model which file holds the picture.
#
# In the prompt box a picture is its placeholder; the picture itself is held
# apart, and dropped when anything else is sent. So a draft cut in vim mode
# and put back after a `/model`, a placeholder pasted as text and a message
# recalled with the up arrow all go out as letters alone. Claude Code still
# has each pasted picture at
#   /tmp/claude-<uid>/<project>/<session id>/images/<N>.<ext>
# (<project> follows the directory the session was in when it was pasted).
#
# The number alone does not say which picture. The up arrow also recalls
# messages other sessions sent from the same folder, whose numbers are
# theirs, and a number can be used again once its file is gone. So the words
# around the placeholder are looked up in the seat's history.jsonl. Sent
# first by another session, that session's picture is named too; sent before
# the file was written, that is said. The model has the pictures and the
# message to judge by.
#
# What did come is in `attachments`, as copies of the same files, so it is
# told from what did not by content. The hook also fires for a message
# queued in the middle of a turn. Never fails the prompt: every path exits 0.
set -u

input="$(cat)"
case "$input" in *'[Image #'*) ;; *) exit 0 ;; esac

TMP_BASE="${LOST_IMAGE_TMP:-/tmp}/claude-$(id -u)"

field() { jq -r "$1" <<< "$input" 2>/dev/null; }
sid="$(field '.session_id // empty')"
[[ "$sid" =~ ^[0-9a-fA-F-]{36}$ ]] || exit 0
prompt="$(field '.prompt // empty')"

# A report or another session's message may quote a placeholder; only what the
# user sends had a picture behind it.
from_elsewhere='^[[:space:]]*(Another Claude session sent a message:[[:space:]]*)?<(task-notification|cross-session-message|agent-message|teammate-message|system-reminder)[[:space:]>]'
[[ "$prompt" =~ $from_elsewhere ]] && exit 0

numbers="$(grep -oE '\[Image #[0-9]{1,6}\]' <<< "$prompt" | tr -dc '0-9\n' | awk '!seen[$0]++' | head -n 20)"
[ -n "$numbers" ] || exit 0

attached=()
while IFS= read -r f; do attached+=("$f"); done < <(field '.attachments[]? | select(.type == "image") | .file_path // ""')
named="$(wc -l <<< "$numbers" | tr -d ' ')"
[ "${#attached[@]}" -ge "$named" ] && exit 0

mtime() { stat -c %Y "$1" 2>/dev/null || stat -f %m "$1" 2>/dev/null; }
clock() { jq -nr --argjson t "$1" '$t | strflocaltime("%a %d %b %H:%M")'; }

# The newest file for image $2 of session $1.
picture() {
    local f best="" t best_t=0
    for f in "$TMP_BASE"/*/"$1"/images/"$2".*; do
        [ -f "$f" ] && [ ! -L "$f" ] && [ -s "$f" ] && [ -O "$f" ] || continue
        t="$(mtime "$f")"
        [ "${t:-0}" -ge "$best_t" ] && best="$f" best_t="$t"
    done
    printf '%s' "$best"
}

came() {
    local a
    for a in ${attached[@]+"${attached[@]}"}; do
        [ -n "$a" ] && cmp -s "$a" "$1" && return 0
    done
    return 1
}

# "<session id> <epoch seconds> <whole|part>" of the first message sent from
# this folder with image $1 among the same words: its whole line, or enough
# of what stands before or after it, since a recalled message may be edited.
# `whole` where the message is this one unchanged. Nothing where there is none.
folder="$(dirname "$(field '.transcript_path // "/x/x/x/x"')")"
history="$(dirname "$(dirname "$folder")")/history.jsonl"
first_sent() {
    [ -f "$history" ] || return 0
    grep -F -- "[Image #$1]" "$history" 2>/dev/null | jq -rR --arg p "$prompt" --arg i "[Image #$1]" --arg f "${folder##*/}" '
        def around: split("\n")[] | select(contains($i)) | split($i) | [.[0][-24:], .[1][:24]];
        def trim: gsub("^\\s+|\\s+$"; "");
        def words: gsub("\\[Image #[0-9]+\\]|[^\\p{L}\\p{N}]"; "") | length >= 6;
        ([$p | around] | first) as $w
        | fromjson? | select(.sessionId and .timestamp)
        | select((.project // "" | gsub("[^A-Za-z0-9]"; "-")) == $f)
        | select(any(.display // "" | around;
            (.[0] == $w[0] and ($w[0] | words)) or (.[1] == $w[1] and ($w[1] | words)) or (. == $w and ($w | add | gsub("[^\\p{L}\\p{N}]"; "") != ""))))
        | "\(.timestamp / 1000 | floor) \(.sessionId) \(if (.display | trim) == ($p | trim) then "whole" else "part" end)"' 2>/dev/null \
        | sort -n | head -n1 | awk '{print $2, $1, $3}'
}

found=""
gone=""
while IFS= read -r n; do
    own="$(picture "$sid" "$n")"
    [ -n "$own" ] && came "$own" && continue
    read -r owner sent match <<< "$(first_sent "$n")"
    [[ "${owner:-}" =~ ^[0-9a-fA-F-]{36}$ ]] || owner="$sid" sent=""
    lines=""
    if [ -n "$own" ]; then
        lines="- [Image #$n], pasted in this session $(clock "$(mtime "$own")"): $own"
        if [ "$owner" = "$sid" ] && [ -n "$sent" ] && [ "$(mtime "$own")" -gt $((sent + 2)) ]; then
            lines+=" (a message with these words was first sent $(clock "$sent"), before this picture was pasted: if it is that message again, its picture is gone)"
        fi
        lines+=$'\n'
    fi
    if [ "$owner" != "$sid" ]; then
        other="$(picture "$owner" "$n")"
        if [ -n "$other" ] && [ "$(mtime "$other")" -le $((sent + 2)) ]; then
            if [ "$match" = whole ]; then
                lines="- [Image #$n], as another session had it when it sent this very message $(clock "$sent"), so most likely the one meant: $other"$'\n'"$lines"
            else
                lines+="- [Image #$n], as another session had it when it sent these words $(clock "$sent"), if this is that message recalled: $other"$'\n'
            fi
        elif [ -n "$own" ]; then
            lines="${lines%$'\n'} (another session sent these words $(clock "$sent") with a picture of its own: if this is that message recalled, its picture is gone)"$'\n'
        fi
    fi
    if [ -n "$lines" ]; then found+="$lines"; else gone+="- [Image #$n]"$'\n'; fi
done <<< "$numbers"
[ -n "$found$gone" ] || exit 0

text="[lost-image] The user's message names pictures that did not come with it (${#attached[@]} of $named attached): Claude Code sends only the letters of a placeholder that was cut and put back, or recalled from history."
if [ -n "$found" ]; then
    text+=$'\n'"On disk. Where the message is about the picture, read the file before answering, and if what it shows does not fit the message, or two could be meant, say so instead of guessing:"$'\n'"${found%$'\n'}"
fi
if [ -n "$gone" ]; then
    text+=$'\n'"The file is gone. Where the message is about the picture, tell the user it did not come through and ask for it again:"$'\n'"${gone%$'\n'}"
fi
text+=$'\n'"Where the message only mentions a number, as in a quote, leave this aside."

jq -nc --arg t "$text" '{hookSpecificOutput: {hookEventName: "UserPromptSubmit", additionalContext: $t}}' 2>/dev/null
exit 0
