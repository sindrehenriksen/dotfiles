#!/usr/bin/env bash
# Renewals in the session alias file (desk-lib/session-aliases.sh), as
# session-status.sh records them: on its own as it lists the sessions, when
# a live session took the name of an older one that is not live, and by
# hand with `renew`. What the reader then says (renewed_to, resolve), the
# follows and queue moved to the new id, the cases that record nothing, and
# the prune of whole chains. From-scratch fixtures on two work seats.
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/platform.sh
source "$HERE/lib/platform.sh"
READER="$HERE/../session-status.sh"
pass=0
fail=0
ok() { pass=$((pass + 1)); printf 'ok   - %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf 'FAIL - %s\n' "$1"; }
assert_eq() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (expected [$2], got [$3])"; fi; }

TMP=$(mktemp -d)
live_pids=()
holder=""
cleanup() {
	for p in "${live_pids[@]:-}" $holder; do
		[ -n "$p" ] && { kill "$p" 2> /dev/null; wait "$p" 2> /dev/null; }
	done
	rm -rf "$TMP"
}
trap cleanup EXIT

export HOME="$TMP/home"
S1="$HOME/.claude-work"
S2="$HOME/.claude-work-2"
export CLAUDE_CONFIG_DIR="$S1"
export CLAUDE_SESSION_STORE="$TMP/store"
export CLAUDE_SESSION_RECORDER_LOG="$TMP/recorder.log"
export CLAUDE_SESSION_READER_CACHE="$TMP/cache"
export CLAUDE_SESSION_ALIASES="$TMP/aliases.json"
export DESK_STATE_DIR="$TMP/desk"
export DESK_QUEUE_DIR="$TMP/queue"
export DESK_FOLLOW_FILE="$DESK_STATE_DIR/follow.json"
export DESK_FOLLOW_STATE_FILE="$DESK_STATE_DIR/follow-state.json"
export DESK_LOCK_ROOT="$TMP/lock"
mkdir -p "$S1/sessions" "$S2/sessions" "$S1/projects/-p" "$S2/projects/-p" "$CLAUDE_SESSION_STORE" "$TMP/bin" "$DESK_STATE_DIR" "$DESK_LOCK_ROOT"

id() { printf '%s-0000-4000-8000-%012d' "$1" "$2"; }

# session <seat dir> <id> <name> <iso time it took the name>: a transcript
# with the name and one timestamped record, its custom-title.json, and a
# start event.
session() {
	local tp="$1/projects/-p/$2.jsonl"
	{ printf '{"type":"custom-title","customTitle":"%s","sessionId":"%s"}\n' "$3" "$2"
	  printf '{"type":"user","sessionId":"%s","timestamp":"%s","message":{"role":"user","content":"hi"}}\n' "$2" "$4"; } > "$tp"
	mkdir -p "$1/projects/-p/$2"
	printf '{"customTitle":"%s","by":"user","at":"%s"}\n' "$3" "$4" > "$1/projects/-p/$2/custom-title.json"
	jq -cn --arg sid "$2" --arg tp "$tp" '{session_id:$sid, cwd:"/tmp", transcript_path:$tp, source:"startup"}' \
		| "$HERE/../hooks/session-recorder.sh" start
}
ended() {
	jq -cn --arg sid "$1" '{session_id:$sid, reason:"prompt_input_exit"}' | "$HERE/../hooks/session-recorder.sh" end
}
# live <seat dir> <id> <name>: a running stand-in holding it.
live() {
	local pid now
	start_claude_stand_in "$TMP/bin" 120
	pid=$!
	live_pids+=("$pid")
	now=$(date +%s)
	jq -n --arg pid "$pid" --arg sid "$2" --arg ps "$(proc_start_of "$pid")" --argjson u "$((now * 1000))" --arg name "$3" \
		'{pid:($pid|tonumber), sessionId:$sid, cwd:"/tmp", startedAt:$u, procStart:$ps, name:$name, nameSource:"user", status:"idle", updatedAt:$u}' \
		> "$1/sessions/$pid.json"
}
listing() { "$READER" 2> /dev/null; }
field() { jq -r --arg id "$2" 'select(.id == $id) | .'"$3" <<< "$1"; }
alias_of() { jq -r --arg o "$1" '.aliases[$o] // empty | '"$2" "$CLAUDE_SESSION_ALIASES" 2> /dev/null; }

echo "=== a live session takes an older one's name: renewed, on its own ==="
P=$(id aaaaaaaa 1) L=$(id aaaaaaaa 2)
session "$S1" "$P" area 2026-12-01T10:00:00.000Z
ended "$P"
session "$S2" "$L" area 2026-12-02T10:00:00.000Z
live "$S2" "$L" area
printf '{"entries":{"%s":{"label":"area","keys":["ABC-1"],"related":[],"added_at":1}}}\n' "$P" > "$DESK_FOLLOW_FILE"
printf '{"queues":{"%s":{"changes":["x"]}},"last_sent":{"%s":5}}\n' "$P" "$P" > "$DESK_FOLLOW_STATE_FILE"
mkdir -p "$DESK_QUEUE_DIR/$P" "$DESK_QUEUE_DIR/.delivered/$P"
printf '{"from":"x","text":"waiting"}\n' > "$DESK_QUEUE_DIR/$P/1-1-1.json"

out="$(listing)"
assert_eq "the old id is recorded as renewed to the new one" "$L renewed auto area" "$(alias_of "$P" '"\(.id) \(.kind) \(.by) \(.name)"')"
assert_eq "...with the seat each is on" "$S1 $S2" "$(alias_of "$P" '"\(.from_seat) \(.seat)"')"
assert_eq "the same listing lists the old id as renewed_to the new one" "$L" "$(field "$out" "$P" renewed_to)"
assert_eq "...not moved_to" null "$(field "$out" "$P" moved_to)"
assert_eq "...and not left open" false "$(field "$out" "$P" left_open)"
hit="$("$READER" resolve "$P")"
assert_eq "resolve <old id> gives the new one" "$L $P" "$(jq -r '"\(.id) \(.resolved_from)"' <<< "$hit")"
assert_eq "resolve <name> gives the new one" "$L" "$("$READER" resolve area | jq -r .id)"
assert_eq "the follow list moved to the new id" "$L" "$(jq -r '.entries | keys | join(",")' "$DESK_FOLLOW_FILE")"
assert_eq "...and the follow pass's state" "$L $L" "$(jq -r '"\(.queues | keys[0]) \(.last_sent | keys[0])"' "$DESK_FOLLOW_STATE_FILE")"
assert_eq "the waiting message moved to the new id's queue" "1-1-1.json" "$(ls "$DESK_QUEUE_DIR/$L" 2> /dev/null)"
assert_eq "...and the deliveries" "yes no" "$([ -d "$DESK_QUEUE_DIR/.delivered/$L" ] && echo yes || echo no) $([ -e "$DESK_QUEUE_DIR/$P" ] && echo yes || echo no)"
got="$(bash -c 'source "$1/../desk-lib/common.sh"; source "$1/../desk-lib/follow.sh"; desk_follow_resolve_session "$2"' _ "$HERE" "$P")"
assert_eq "desk-follow and desk-queue given the old id reach the new one" "$L" "$got"
got="$(DESK_READER="$READER" bash -c 'source "$1/../desk-lib/common.sh"; source "$1/../desk-lib/follow.sh"; desk_follow_address "$2"' _ "$HERE" "$P")"
assert_eq "a message addressed to the old id goes to the new one by its name" area "$got"
before="$(cat "$CLAUDE_SESSION_ALIASES")"
listing > /dev/null
assert_eq "a second listing writes nothing" "$before" "$(cat "$CLAUDE_SESSION_ALIASES")"

echo "=== only the one last active of several older holders ==="
O1=$(id bbbbbbbb 1) O2=$(id bbbbbbbb 2) N=$(id bbbbbbbb 3)
session "$S1" "$O1" topic 2026-11-01T10:00:00Z
ended "$O1"
touch -t 202611011000 "$S1/projects/-p/$O1.jsonl"
session "$S1" "$O2" topic 2026-11-10T10:00:00Z
ended "$O2"
touch -t 202611101000 "$S1/projects/-p/$O2.jsonl"
session "$S1" "$N" topic 2026-12-01T10:00:00Z
live "$S1" "$N" topic
listing > /dev/null
assert_eq "the last active is renewed to the live one" "$N" "$(alias_of "$O2" .id)"
assert_eq "the one before it gets nothing" "" "$(alias_of "$O1" .id)"
listing > /dev/null
assert_eq "...not on a later listing either" "" "$(alias_of "$O1" .id)"

echo "=== nothing recorded ==="
# The live one took the name before the other did.
Q=$(id cccccccc 1) R=$(id cccccccc 2)
session "$S1" "$Q" late 2026-12-05T10:00:00Z
ended "$Q"
session "$S1" "$R" late 2026-12-01T10:00:00Z
live "$S1" "$R" late
# Two live sessions with one name, beside an older one.
T1=$(id dddddddd 1) T2=$(id dddddddd 2) T0=$(id dddddddd 3)
session "$S1" "$T0" twin 2026-11-01T10:00:00Z
ended "$T0"
session "$S1" "$T1" twin 2026-12-01T10:00:00Z
live "$S1" "$T1" twin
session "$S2" "$T2" twin 2026-12-02T10:00:00Z
live "$S2" "$T2" twin
listing > /dev/null
assert_eq "not when the live one took the name first" "" "$(alias_of "$Q" .id)"
assert_eq "not while two live sessions share the name" "" "$(alias_of "$T0" .id)$(alias_of "$T1" .id)$(alias_of "$T2" .id)"

echo "=== the follow pass holding its lock: nothing yet, then recorded ==="
U=$(id eeeeeeee 1) V=$(id eeeeeeee 2)
session "$S1" "$U" locked 2026-12-01T10:00:00Z
ended "$U"
session "$S1" "$V" locked 2026-12-02T10:00:00Z
live "$S1" "$V" locked
perl -MFcntl=:flock -e 'open(my $f, ">>", $ARGV[0]) or die; flock($f, LOCK_EX) or die; print "held\n"; $| = 1; sleep 60' \
	"$DESK_LOCK_ROOT/follow.flock" > "$TMP/held" &
holder=$!
for _ in $(seq 1 50); do [ -s "$TMP/held" ] && break; sleep 0.1; done
listing > /dev/null
assert_eq "while the pass holds the lock nothing is recorded" "" "$(alias_of "$U" .id)"
kill "$holder" 2> /dev/null
wait "$holder" 2> /dev/null
holder=""
listing > /dev/null
assert_eq "the next listing records it" "$V" "$(alias_of "$U" .id)"

echo "=== by hand ==="
H1=$(id abcdef01 1) H2=$(id ffffffff 2) H3=$(id ffffffff 3)
session "$S1" "$H1" old-name 2026-12-01T10:00:00Z
ended "$H1"
session "$S2" "$H2" new-name 2026-11-01T10:00:00Z
ended "$H2"
session "$S2" "$H3" third 2026-11-01T10:00:00Z
ended "$H3"
mkdir -p "$DESK_QUEUE_DIR/$H1"
printf '{"from":"x","text":"waiting"}\n' > "$DESK_QUEUE_DIR/$H1/2-2-2.json"
said="$("$READER" renew "${H1:0:8}" new-name 2>&1)"
rc=$?
assert_eq "renew <old prefix> <new name> records it" "0 $H2 renewed hand" "$rc $(alias_of "$H1" '"\(.id) \(.kind) \(.by)"')"
assert_eq "...says so" "renewed: $H1 -> $H2" "$(grep '^renewed:' <<< "$said" | cut -d' ' -f1-4)"
assert_eq "...and moves the queue" "2-2-2.json" "$(ls "$DESK_QUEUE_DIR/$H2" 2> /dev/null)"
assert_eq "the listing lists it as renewed" "$H2" "$(field "$(listing)" "$H1" renewed_to)"
"$READER" renew "$H1" "$H2" > /dev/null 2>&1
assert_eq "the same again is no error" 0 $?
"$READER" renew "$H1" "$H3" > /dev/null 2>&1
assert_eq "an old id with an alias to another is refused" 1 $?
"$READER" renew "$H2" "$H1" > /dev/null 2>&1
assert_eq "a new one whose aliases lead back to the old one is refused" 1 $?
"$READER" renew "$H3" "$H3" > /dev/null 2>&1
assert_eq "the same session twice is refused" 1 $?
"$READER" renew "$(id 99999999 9)" "$H3" > /dev/null 2>&1
assert_eq "an id the reader does not know is refused" 1 $?
"$READER" renew "$H3" > /dev/null 2>&1
assert_eq "a missing argument is a usage error" 2 $?

echo "=== the prune judges whole chains ==="
export CLAUDE_SESSION_ALIASES="$TMP/prune.json"
k() { id 12345678 "$1"; } # ids no session has
G=$(id 77777777 1)
session "$S1" "$G" first 2026-01-01T00:00:00Z
ended "$G"
Z=$(id 77777777 2)
session "$S2" "$Z" last 2026-01-01T00:00:00Z
ended "$Z"
jq -n --arg s1 "$S1" --arg s2 "$S2" --arg other "$TMP/elsewhere" \
	--arg g "$G" --arg a2 "$(k 2)" --arg a3 "$(k 3)" --arg a4 "$(k 4)" \
	--arg b1 "$(k 11)" --arg b2 "$(k 12)" --arg b3 "$(k 13)" --arg z "$Z" \
	--arg c1 "$(k 21)" --arg c2 "$(k 22)" --arg c3 "$(k 23)" \
	--arg d1 "$(k 31)" --arg d2 "$(k 32)" --arg e1 "$(k 41)" --arg e2 "$(k 42)" '
	{aliases: {
		($g): {id: $a2, kind: "moved", seat: $s2, from_seat: $s1},
		($a2): {id: $a3, kind: "renewed", seat: $s2, from_seat: $s2},
		($a3): {id: $a4, kind: "moved", seat: $s1, from_seat: $s2},
		($b1): {id: $b2, kind: "renewed", seat: $s1, from_seat: $s1},
		($b2): {id: $b3, kind: "moved", seat: $s2, from_seat: $s1},
		($b3): {id: $z, kind: "renewed", seat: $s2, from_seat: $s2},
		($c1): {id: $c2, kind: "renewed", seat: $s1, from_seat: $s1},
		($c2): {id: $c3, kind: "moved", seat: $s2, from_seat: $s1},
		($d1): {id: $d2, kind: "moved", seat: $other, from_seat: $s1},
		($e1): {id: $e2}
	}}' > "$CLAUDE_SESSION_ALIASES"
listing > /dev/null
kept=""
for o in "$G" "$(k 2)" "$(k 3)" "$(k 11)" "$(k 12)" "$(k 13)" "$(k 31)" "$(k 41)"; do
	[ -n "$(alias_of "$o" .id)" ] && kept="${kept}y" || kept="${kept}n"
done
assert_eq "a chain none of whose ids is known goes whole, the rest stays" yyyyyyyy "$kept"
assert_eq "...the one gone is that chain" "" "$(alias_of "$(k 21)" .id)$(alias_of "$(k 22)" .id)"
# shellcheck source=../desk-lib/session-aliases.sh
source "$HERE/../desk-lib/session-aliases.sh"
assert_eq "a 3-hop chain with only its first transcript left: its middle still leads to the end" \
	"$(k 4) $(k 4)" "$(session_alias_follow "$(k 2)") $(session_alias_follow "$G")"
assert_eq "a 3-hop chain with only its last transcript left: every old id leads to it" \
	"$Z $Z $Z" "$(session_alias_follow "$(k 11)") $(session_alias_follow "$(k 12)") $(session_alias_follow "$(k 13)")"
assert_eq "...and resolve of its first old id gives it" "$Z" "$("$READER" resolve "$(k 11)" | jq -r .id)"
assert_eq "a chain naming a seat this run does not cover stays" "$(k 32)" "$(alias_of "$(k 31)" .id)"
assert_eq "a record naming no seat stays" "$(k 42)" "$(alias_of "$(k 41)" .id)"

echo "=== a run that does not see every work seat keeps nothing ==="
jq -n --arg s1 "$S1" --arg x1 "$(k 51)" --arg x2 "$(k 52)" \
	'{aliases: {($x1): {id: $x2, kind: "renewed", seat: $s1, from_seat: $s1}}}' > "$CLAUDE_SESSION_ALIASES"
W1=$(id 88888888 1) W2=$(id 88888888 2)
session "$S1" "$W1" held 2026-12-01T10:00:00Z
ended "$W1"
session "$S1" "$W2" held 2026-12-02T10:00:00Z
live "$S1" "$W2" held
CLAUDE_SESSION_CONFIG_DIRS="$S1" "$READER" > /dev/null 2>&1
assert_eq "a run held to one seat neither prunes nor records" "$(k 52) " "$(alias_of "$(k 51)" .id) $(alias_of "$W1" .id)"
mkdir -p "$HOME/.claude/projects"
CLAUDE_CONFIG_DIR="$HOME/.claude" "$READER" > /dev/null 2>&1
assert_eq "a run over another config dir leaves the work seats' records" "$(k 52)" "$(alias_of "$(k 51)" .id)"
"$READER" > /dev/null 2>&1
assert_eq "a run over every seat does both" " $W2" "$(alias_of "$(k 51)" .id) $(alias_of "$W1" .id)"

echo
echo "=== summary: $pass passed, $fail failed ==="
[ "$fail" -eq 0 ]
