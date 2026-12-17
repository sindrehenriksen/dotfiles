#!/usr/bin/env bash
# session-status.sh with a session alias (desk-lib/session-aliases.sh): an
# old id that moved to a new one resolves to the new one, by id or by a
# prefix of it, a name resolves past the old id, and the listing marks the
# old id as moved and not left open. Also the alias chain and desk-follow's
# resolve of a full id. From-scratch fixtures only.
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
READER="$HERE/../session-status.sh"
pass=0
fail=0
ok() { pass=$((pass + 1)); printf 'ok   - %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf 'FAIL - %s\n' "$1"; }
assert_eq() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (expected [$2], got [$3])"; fi; }

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
export HOME="$TMP/home"
export CLAUDE_CONFIG_DIR="$TMP/config"
export CLAUDE_SESSION_STORE="$TMP/store"
export CLAUDE_SESSION_READER_CACHE="$TMP/cache"
export CLAUDE_SESSION_ALIASES="$TMP/aliases.json"
P="$CLAUDE_CONFIG_DIR/projects/-tmp-p"
mkdir -p "$P" "$CLAUDE_CONFIG_DIR/sessions" "$CLAUDE_SESSION_STORE" "$CLAUDE_SESSION_READER_CACHE" "$HOME"

OLD=aaaaaaaa-1111-4000-8000-000000000001
NEW=bbbbbbbb-2222-4000-8000-000000000002
transcript() { # id name
	printf '{"type":"user","sessionId":"%s","cwd":"/tmp/p","message":{"role":"user","content":"hi"}}\n{"type":"custom-title","customTitle":"%s","sessionId":"%s"}\n' "$1" "$2" "$1" > "$P/$1.jsonl"
}
transcript "$NEW" gamma
transcript "$OLD" gamma
# The old transcript is the newer file, as the history Claude Code appends
# to at the resume is: a name must still resolve to the new id.
touch -t 202601010000 "$P/$NEW.jsonl"
# A start event and no end: left open, until the alias says it moved.
jq -cn '{event:"start", time:1, source:"startup", cwd:"/tmp/p", boot:"1"}' > "$CLAUDE_SESSION_STORE/$OLD.jsonl"

assert_eq "without an alias the old id resolves to itself" "$OLD" "$("$READER" resolve "$OLD" | jq -r .id)"
assert_eq "without an alias the old id is left open" true "$("$READER" | jq -r --arg id "$OLD" 'select(.id == $id) | .left_open')"

printf '{"aliases":{"%s":{"id":"%s","seat":"%s"}}}\n' "$OLD" "$NEW" "$CLAUDE_CONFIG_DIR" > "$CLAUDE_SESSION_ALIASES"
hit="$("$READER" resolve "$OLD")"
assert_eq "the old id resolves to the new one" "$NEW $OLD" "$(jq -r '"\(.id) \(.resolved_from)"' <<< "$hit")"
assert_eq "so does an 8-character prefix of it" "$NEW" "$("$READER" resolve "${OLD:0:8}" | jq -r .id)"
assert_eq "the name resolves to the new id, not the moved one" "$NEW" "$("$READER" resolve gamma | jq -r .id)"
assert_eq "the new id resolves to itself" "$NEW null" "$("$READER" resolve "$NEW" | jq -r '"\(.id) \(.resolved_from)"')"
assert_eq "the listing marks the old id as moved" "$NEW" "$("$READER" | jq -r --arg id "$OLD" 'select(.id == $id) | .moved_to')"
assert_eq "...and keeps its entry, with its history" "$P/$OLD.jsonl" "$("$READER" | jq -r --arg id "$OLD" 'select(.id == $id) | .transcript_path')"
assert_eq "...never left open" false "$("$READER" | jq -r --arg id "$OLD" 'select(.id == $id) | .left_open')"

# An alias whose new id the reader does not know yet leaves the old id as is.
printf '{"aliases":{"%s":{"id":"cccccccc-3333-4000-8000-000000000003"}}}\n' "$OLD" > "$CLAUDE_SESSION_ALIASES"
assert_eq "an alias to an unknown id falls back to the old id" "$OLD" "$("$READER" resolve "$OLD" | jq -r .id)"

# The chain, and desk-follow's resolve of a full id (desk-queue's too).
C=cccccccc-3333-4000-8000-000000000003
printf '{"aliases":{"%s":{"id":"%s"},"%s":{"id":"%s"}}}\n' "$OLD" "$NEW" "$NEW" "$C" > "$CLAUDE_SESSION_ALIASES"
# shellcheck source=../desk-lib/session-aliases.sh
source "$HERE/../desk-lib/session-aliases.sh"
assert_eq "a chain of aliases is followed to its end" "$C" "$(session_alias_follow "$OLD")"
session_alias_follow "$C" > /dev/null; assert_eq "an id that is no alias is not followed" 1 $?
got="$(DESK_STATE_DIR="$TMP/desk" bash -c 'source "$1/../desk-lib/common.sh"; source "$1/../desk-lib/follow.sh"; desk_follow_resolve_session "$2"' _ "$HERE" "$OLD")"
assert_eq "desk-follow and desk-queue given the old id reach the new one" "$C" "$got"

echo
echo "=== summary: $pass passed, $fail failed ==="
[ "$fail" -eq 0 ]
