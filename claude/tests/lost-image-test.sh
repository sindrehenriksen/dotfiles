#!/usr/bin/env bash
# claude/hooks/lost-image.sh: names the file of a picture a message names and
# did not bring, and says so where the number may mean another picture. Fed
# made-up prompts over a scratch temp dir and seat.
set -u

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOOK="$HERE/../hooks/lost-image.sh"

pass=0
fail=0
ok() { pass=$((pass + 1)); printf 'ok   - %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf 'FAIL - %s\n' "$1"; }
has() { case "$3" in *"$2"*) ok "$1" ;; *) bad "$1 (no [$2] in [${3:0:900}])" ;; esac; }
hasnt() { case "$3" in *"$2"*) bad "$1 (found [$2])" ;; *) ok "$1" ;; esac; }
none() { if [ -z "$2" ]; then ok "$1"; else bad "$1 (got [${2:0:600}])"; fi; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
export LOST_IMAGE_TMP="$TMP/tmp"
SEAT="$TMP/seat"
A="aaaaaaaa-1111-4111-8111-111111111111"
B="bbbbbbbb-2222-4222-8222-222222222222"
mkdir -p "$SEAT/projects/-w"
: > "$SEAT/history.jsonl"

# image <session> <N> <content> <epoch> [project]: a pasted picture's file.
image() {
    local d
    d="$LOST_IMAGE_TMP/claude-$(id -u)/${5:--w}/$1/images"
    mkdir -p "$d"
    printf '%s' "$3" > "$d/$2.png"
    touch -t "$(date -r "$4" +%Y%m%d%H%M.%S 2>/dev/null || date -d "@$4" +%Y%m%d%H%M.%S)" "$d/$2.png"
    printf '%s' "$d/$2.png"
}
# sent <session> <epoch> <text> [folder]: a line of the seat's prompt history.
sent() { jq -nc --arg w "${4:-/w}" --arg s "$1" --argjson t "$2" --arg d "$3" '{display: $d, pastedContents: {}, timestamp: ($t * 1000), project: $w, sessionId: $s}' >> "$SEAT/history.jsonl"; }
# told <text> [attached file...]: what the hook adds to that message in A.
told() {
    local text="$1"
    shift
    jq -nc --arg s "$A" --arg p "$text" --arg t "$SEAT/projects/-w/$A.jsonl" \
        '{session_id: $s, transcript_path: $t, hook_event_name: "UserPromptSubmit", prompt: $p}
        + if $ARGS.positional == [] then {} else {attachments: [$ARGS.positional[] | {type: "image", media_type: "image/png", file_path: .}]} end' --args -- "$@" \
        | "$HOOK" | jq -r '.hookSpecificOutput | select(.hookEventName == "UserPromptSubmit") | .additionalContext'
}

echo "=== a draft put back without its pictures ==="
one="$(image "$A" 1 red 1000000)"
two="$(image "$A" 2 blue 1000100)"
out="$(told $'\nsee [Image #1] here\nand [Image #2]')"
has "the file is named" "- [Image #1], pasted in this session $(jq -nr '1000000 | strflocaltime("%a %d %b %H:%M")'): $one" "$out"
has "each of them" "$two" "$out"
has "and how many came" "(0 of 2 attached)" "$out"
none "a message with no placeholder is left alone" "$(told 'nothing here')"
none "so is one that quotes a report" "$(told '<task-notification>see [Image #1]</task-notification>')"
moved="$(image "$A" 3 green 1000200 -w-elsewhere)"
has "a picture pasted from another directory is found" "$moved" "$(told 'and [Image #3]')"
touch "$LOST_IMAGE_TMP/claude-$(id -u)/-w/$A/images/4.png"
has "one whose file is gone or empty is asked for again" "ask for it again:"$'\n'"- [Image #4]" "$(told 'and [Image #4]')"

echo "=== what came is not named ==="
cp "$one" "$TMP/copy1"
cp "$two" "$TMP/copy2"
none "all of them" "$(told 'see [Image #1] and [Image #2]' "$TMP/copy1" "$TMP/copy2")"
none "one named twice" "$(told 'see [Image #1], yes [Image #1]' "$TMP/copy1")"
out="$(told 'see [Image #1] and [Image #2]' "$TMP/copy2")"
has "one of two: the other is" "$one" "$out"
hasnt "and only that" "$two" "$out"

echo "=== recalled from history ==="
theirs="$(image "$B" 1 yellow 999000)"
sent "$B" 999010 'the harbour in [Image #1] at dusk'
out="$(told 'the harbour in [Image #1] at dusk')"
has "another session's message: its picture" "$theirs" "$out"
has "first, as the likelier" "so most likely the one meant: $theirs"$'\n'"- [Image #1], pasted in this session" "$out"
sent "$B" 999020 'the bridge in [Image #1] by night' /elsewhere
hasnt "a message sent from another folder is none it can recall" "$theirs" "$(told 'the bridge in [Image #1] by night')"
has "edited after the recall too" "$theirs" "$(told 'the harbour in [Image #1] at dawn')"
hasnt "other words are this session's" "$theirs" "$(told 'a boat in [Image #1]')"
hasnt "a bare placeholder is this session's" "$theirs" "$(told '[Image #1]')"
sent "$A" 1000500 'the ferry in [Image #2]'
hasnt "this session's own message: nothing to add" "first sent" "$(told 'the ferry in [Image #2]')"
image "$A" 2 violet 1000900 > /dev/null
has "its number given to another picture since: said" "before this picture was pasted" "$(told 'the ferry in [Image #2]')"
rm "$theirs"
has "another session's picture gone: said" "if this is that message recalled, its picture is gone" "$(told 'the harbour in [Image #1] at dusk')"

echo "=== never in the way ==="
printf 'not json [Image #1]' | "$HOOK" > "$TMP/out"
if [ $? -eq 0 ] && [ ! -s "$TMP/out" ]; then ok "broken input: silent, exit 0"; else bad "broken input"; fi
if [ "$(jq '[.hooks.UserPromptSubmit[].hooks[].command | select(endswith("/lost-image.sh"))] | length' "$HERE/../settings.json")" = 1 ]; then ok "registered once"; else bad "registered once"; fi

printf '\n%s passed, %s failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
