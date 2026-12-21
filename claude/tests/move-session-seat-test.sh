#!/usr/bin/env bash
# move-session-seat.sh against fixtures in a temp HOME, with a fake reader
# and a fake desk surface that plays Claude Code's part: a resume on the
# other seat writes a new transcript forkedFrom the old id. Covers the move
# outside the desk (resume printed, finished by a second run) and inside it
# (--end, resume and /rename typed), what is re-keyed, and the refusals.
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/platform.sh
source "$HERE/lib/platform.sh"
MOVE="$HERE/../move-session-seat.sh"
pass=0
fail=0
ok() { pass=$((pass + 1)); printf 'ok   - %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf 'FAIL - %s\n' "$1"; }
assert_eq() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (expected [$2], got [$3])"; fi; }
assert_has() { case "$3" in *"$2"*) ok "$1" ;; *) bad "$1 (no [$2] in [$3])" ;; esac; }

TMP=$(mktemp -d)
standin=""
cleanup() {
	[ -z "$standin" ] || { kill "$standin" 2> /dev/null; wait "$standin" 2> /dev/null; }
	rm -rf "$TMP"
}
trap cleanup EXIT
export HOME="$TMP/home"
S1="$HOME/.claude-work"
S2="$HOME/.claude-work-2"
mkdir -p "$S1/sessions" "$S2/projects" "$TMP/bin"
export CLAUDE_SESSION_ALIASES="$TMP/aliases.json"
export DESK_STATE_DIR="$TMP/desk"
export DESK_QUEUE_DIR="$TMP/queue"
export MOVE_SESSION_WAIT_SECS=5 MOVE_SESSION_POLL_SECS=0.2 MOVE_SESSION_GRACE_SECS=5
ENTRIES="$TMP/entries.ndjson"
: > "$ENTRIES"

cat > "$TMP/reader" << 'EOS'
#!/usr/bin/env bash
[ "${1:-}" = resolve ] && { jq -c --arg n "$2" 'select(.name == $n)' "$ENTRIES"; exit; }
cat "$ENTRIES"
EOS
chmod +x "$TMP/reader"
export DESK_READER="$TMP/reader" ENTRIES

# The fake desk: `where` from desk-hosts, `screen` from screen-state, `keys`
# logged to typed. A typed resume makes the new transcript and its entry, as
# Claude Code's copy does; a typed /rename names it.
cat > "$TMP/desk-cli" << 'EOS'
#!/usr/bin/env bash
cmd=$1; shift
while [ $# -gt 0 ]; do case "$1" in --*) eval "opt_${1#--}=\$2"; shift 2 ;; *) shift ;; esac; done
case "$cmd" in
	where) line="$(grep "^$opt_session	" "$T/desk-hosts" 2> /dev/null)" || exit 1; printf '%s\n' "${line#*	}" ;;
	list) printf '[{"id":"d1","pid":1}]\n' ;;
	screen) printf ' 0 |%s\n' "$(cat "$T/screen-text" 2> /dev/null)"; printf 'cursor 0,0\n'; cat "$T/screen-state" ;;
	keys)
		text="$(jq -r '.' <<< "$opt_data")"
		printf '%s\n' "$text" >> "$T/typed"
		case "$text" in
			*"--resume "*)
				old="${text##*--resume }"; old="${old%$'\r'}"
				new="$(cat "$T/next-id")"
				f="$HOME/.claude-work-2/projects/-p/$new.jsonl"
				{ printf '{"type":"session-owner","sessionId":"%s"}\n' "$new"
				  printf '{"type":"user","sessionId":"%s","forkedFrom":{"sessionId":"%s","messageUuid":"m"}}\n' "$new" "$old"; } > "$f"
				printf '{"id":"%s","live":true,"status":"idle","name":"a prompt (Branch)","name_source":"user","config_dir":"%s"}\n' \
					"$new" "$HOME/.claude-work-2" >> "$ENTRIES"
				printf '%s\td2\trunning\n' "$new" >> "$T/desk-hosts" ;;
			"/rename "*)
				nm="${text#/rename }"; nm="${nm%$'\r'}"
				new="$(cat "$T/next-id")"
				jq -c --arg id "$new" --arg nm "$nm" 'if .id == $id then .name = $nm else . end' "$ENTRIES" > "$ENTRIES.tmp" && mv "$ENTRIES.tmp" "$ENTRIES" ;;
		esac ;;
	*) exit 2 ;;
esac
EOS
chmod +x "$TMP/desk-cli"
export DESK_SURFACE_CLI="$TMP/desk-cli" T="$TMP"
: > "$TMP/desk-hosts"
printf '{"state":"idle","box":{"text":"","empty":true}}\n' > "$TMP/screen-state"

# --- outside the desk: resume printed, finished by running it again ---

ID=aaaaaaaa-0000-4000-8000-000000000001
NEW=bbbbbbbb-0000-4000-8000-000000000002
mkdir -p "$S1/projects/-p/$ID/subagents" "$S1/file-history/$ID"
{ echo '{"cwd":"/tmp/x","type":"user"}'; echo '{"type":"custom-title","customTitle":"alpha"}'; } > "$S1/projects/-p/$ID.jsonl"
echo sub > "$S1/projects/-p/$ID/subagents/a.jsonl"
echo snap > "$S1/file-history/$ID/f"
printf '{"id":"%s","live":true,"name":"alpha","name_source":"user","cwd":"/tmp/x","config_dir":"%s"}\n' "$ID" "$S1" > "$ENTRIES"

"$MOVE" $ID 2 > /dev/null 2>&1; assert_eq "a live session is refused" 1 $?
[ -f "$S1/projects/-p/$ID.jsonl" ] && [ ! -e "$S2/projects/-p" ]; assert_eq "...and nothing was moved" 0 $?
"$MOVE" --end $ID 2 > /dev/null 2>&1; assert_eq "--end refuses a session the desk does not host" 1 $?

printf '{"id":"%s","live":false,"name":"alpha","name_source":"user","cwd":"/tmp/x","config_dir":"%s"}\n' "$ID" "$S1" > "$ENTRIES"
out=$("$MOVE" $ID 2 2>&1); assert_eq "a stopped one moves, and waits for its resume" 4 $?
[ -f "$S2/projects/-p/$ID.jsonl" ] && [ -f "$S2/projects/-p/$ID/subagents/a.jsonl" ] && [ -f "$S2/file-history/$ID/f" ]
assert_eq "transcript, its directory and file history are on seat 2" 0 $?
[ ! -e "$S1/projects/-p/$ID.jsonl" ] && [ ! -e "$S1/projects/-p/$ID" ]; assert_eq "nothing of it is left on seat 1" 0 $?
assert_has "it prints the resume command, with the name Remote Control shows" "cd /tmp/x && claude-work-2 --name 'alpha' --resume $ID" "$out"
assert_eq "the move is pending" "$S2" "$(jq -r --arg id $ID '.pending[$id].seat' "$CLAUDE_SESSION_ALIASES")"
out=$("$MOVE" $ID 2 2>&1); assert_eq "run again before the resume: still waiting" 4 $?
assert_has "...printing the resume again" "claude-work-2 --name 'alpha' --resume $ID" "$out"

# Claude Code's copy, as a resume by hand on seat 2 leaves it.
sleep 1
{ echo '{"type":"session-owner"}'; printf '{"type":"user","forkedFrom":{"sessionId":"%s","messageUuid":"m"}}\n' "$ID"; } > "$S2/projects/-p/$NEW.jsonl"
printf '{"id":"%s","live":true,"status":"idle","name":"a prompt (Branch)","name_source":"user","config_dir":"%s"}\n' "$NEW" "$S2" >> "$ENTRIES"
mkdir -p "$DESK_STATE_DIR" "$DESK_QUEUE_DIR/$ID" "$DESK_QUEUE_DIR/.delivered/$ID"
printf '{"entries":{"%s":{"label":"alpha","keys":["ABC-1"]},"cccccccc-0000-4000-8000-000000000003":{"keys":["ABC-2"]}}}\n' "$ID" > "$DESK_STATE_DIR/follow.json"
printf '{"queues":{"%s":["one"]},"last_sent":{"%s":5},"scope":{"ABC-1":"x"}}\n' "$ID" "$ID" > "$DESK_STATE_DIR/follow-state.json"
echo '{"text":"hi"}' > "$DESK_QUEUE_DIR/$ID/1-1-1.json"
echo shown > "$DESK_QUEUE_DIR/.delivered/$ID/1.txt"

out=$("$MOVE" $ID 2 2>&1); assert_eq "run again after the resume: finished" 0 $?
assert_has "it names the new id" "new id: $NEW" "$out"
assert_has "outside the desk it says how to name it" "/rename alpha" "$out"
assert_eq "the follow list is keyed by the new id" "$NEW cccccccc-0000-4000-8000-000000000003" "$(jq -r '.entries | keys | join(" ")' "$DESK_STATE_DIR/follow.json")"
assert_eq "the follow state is keyed by the new id" '["one"] 5' "$(jq -c --arg id $NEW '.queues[$id]' "$DESK_STATE_DIR/follow-state.json") $(jq -c --arg id $NEW '.last_sent[$id]' "$DESK_STATE_DIR/follow-state.json")"
[ -f "$DESK_QUEUE_DIR/$NEW/1-1-1.json" ] && [ ! -e "$DESK_QUEUE_DIR/$ID" ] && [ -f "$DESK_QUEUE_DIR/.delivered/$NEW/1.txt" ]
assert_eq "waiting messages and deliveries moved to the new id" 0 $?
assert_eq "the alias names the new id" "$NEW" "$(jq -r --arg id $ID '.aliases[$id].id' "$CLAUDE_SESSION_ALIASES")"
assert_eq "...and the old transcript as the history" "$S2/projects/-p/$ID.jsonl" "$(jq -r --arg id $ID '.aliases[$id].history' "$CLAUDE_SESSION_ALIASES")"
assert_eq "...and the move is no longer pending" null "$(jq -c --arg id $ID '.pending[$id]' "$CLAUDE_SESSION_ALIASES")"
[ -f "$S2/projects/-p/$ID.jsonl" ]; assert_eq "the history stays where the reader and a search find it" 0 $?
out=$("$MOVE" $ID 2 2>&1); assert_eq "moving it again is refused" 1 $?
assert_has "...following the alias to the new id" "goes on as $NEW" "$out"
"$MOVE" $NEW 3 > /dev/null 2>&1; assert_eq "a seat that does not exist is refused" 1 $?
"$MOVE" $ID > /dev/null 2>&1; assert_eq "a missing seat is a usage error" 2 $?

# --- a move made by hand, finished with --new ---

ID3=ffffffff-0000-4000-8000-000000000006
NEW3=abababab-0000-4000-8000-000000000007
echo '{"type":"custom-title","customTitle":"delta"}' > "$S2/projects/-p/$ID3.jsonl"
cp "$S2/projects/-p/$ID3.jsonl" "$S1/projects/-p/$ID3.jsonl.moved-to-2"
printf '{"type":"user","forkedFrom":{"sessionId":"%s","messageUuid":"m"}}\n' "$ID3" > "$S2/projects/-p/$NEW3.jsonl"
printf '{"id":"%s","live":false,"name":"delta","name_source":"user","cwd":"/tmp/x","config_dir":"%s"}\n' "$ID3" "$S2" >> "$ENTRIES"
printf '{"id":"%s","live":true,"status":"idle","name":"delta","name_source":"user","config_dir":"%s"}\n' "$NEW3" "$S2" >> "$ENTRIES"
mkdir -p "$DESK_QUEUE_DIR/$ID3"
echo '{"text":"late"}' > "$DESK_QUEUE_DIR/$ID3/2-2-2.json"
"$MOVE" --new $NEW $ID3 2 > /dev/null 2>&1; assert_eq "--new refuses an id that is not a copy of it" 1 $?
out=$("$MOVE" --new $NEW3 $ID3 2 2>&1); assert_eq "--new finishes a move made by hand" 0 $?
[ -f "$DESK_QUEUE_DIR/$NEW3/2-2-2.json" ]; assert_eq "...moving the messages left for the old id" 0 $?
assert_eq "...recording the alias and the seat it left" "$NEW3 $S1" "$(jq -r --arg id $ID3 '.aliases[$id] | "\(.id) \(.from_seat)"' "$CLAUDE_SESSION_ALIASES")"
case "$out" in *"/rename"*) bad "a session already named is not renamed: $out" ;; *) ok "a session already named is not renamed" ;; esac

# --- in the desk, with --end ---

ID2=dddddddd-0000-4000-8000-000000000004
NEW2=eeeeeeee-0000-4000-8000-000000000005
echo "$NEW2" > "$TMP/next-id"
mkdir -p "$S1/projects/-q"
{ echo '{"cwd":"/tmp/y","type":"user"}'; echo '{"type":"custom-title","customTitle":"beta"}'; } > "$S1/projects/-q/$ID2.jsonl"
start_claude_stand_in "$TMP/bin" 60
standin=$!
printf '{"pid":%s,"sessionId":"%s","status":"idle","startedAt":%s000}\n' "$standin" "$ID2" "$(date +%s)" > "$S1/sessions/$standin.json"
printf '{"id":"%s","live":true,"status":"idle","pid":%s,"duplicate_pids":false,"name":"beta","name_source":"user","cwd":"/tmp/y","config_dir":"%s","transcript_path":"%s"}\n' \
	"$ID2" "$standin" "$S1" "$S1/projects/-q/$ID2.jsonl" >> "$ENTRIES"
printf '%s\td1\trunning\n' "$ID2" >> "$TMP/desk-hosts"

printf '{"state":"idle","box":{"text":"draft","empty":false}}\n' > "$TMP/screen-state"
"$MOVE" --end beta 2 > /dev/null 2>&1; assert_eq "--end refuses a session with text in its prompt box" 1 $?
kill -0 "$standin" 2> /dev/null && [ -f "$S1/projects/-q/$ID2.jsonl" ]; assert_eq "...leaving it running where it was" 0 $?

printf '{"state":"idle","box":{"text":"","empty":true}}\n' > "$TMP/screen-state"
: > "$TMP/typed"
out=$("$MOVE" --end beta 2 2>&1); rc=$?
assert_eq "--end moves an idle desk session end to end" 0 $rc
sleep 0.3
! kill -0 "$standin" 2> /dev/null; assert_eq "its process was ended" 0 $?
typed="$(cat "$TMP/typed")"
assert_has "the resume was typed into its desk terminal, with its name" " cd '/tmp/y' && CLAUDE_CONFIG_DIR='$S2' claude --name 'beta' --resume $ID2" "$typed"
assert_has "the name was given back with /rename" "/rename beta" "$typed"
assert_has "...and the reader shows it" "named it beta" "$out"
assert_eq "the alias names the new id" "$NEW2" "$(jq -r --arg id $ID2 '.aliases[$id].id' "$CLAUDE_SESSION_ALIASES")"
assert_eq "the first move's alias is kept" "$NEW" "$(jq -r --arg id $ID '.aliases[$id].id' "$CLAUDE_SESSION_ALIASES")"

echo
echo "=== summary: $pass passed, $fail failed ==="
[ "$fail" -eq 0 ]
