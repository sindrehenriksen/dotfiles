#!/usr/bin/env bash
# The central brief (claude/desk-lib/brief.sh), end to end through desk-run:
# what the run directory holds, the message the central session gets, and
# its delivery through the follow pass's pinned send. One fake `claude`
# plays the fetch and the send, running the send's deny hook on what it
# sends; the reader is a fake whose sessions each case writes. Covers: a
# brief waits while the central session is not running and a later run the
# same day sends it; a delivered brief is not sent again; a new day's run
# sends every pending run in one message, oldest first; a failed send keeps
# it pending, and an unconfirmed one is tried once more, then counted as
# sent; idle sessions reach the message through the close step's list; a
# pending run outlives the seven-day sweep; a shared name or none holds a
# brief; a failed pass still briefs; a weekend slot of a weekdays-only pass
# makes none of its own; another pass's pending brief goes with this pass's
# delivery as its own message; notes-changes.txt goes back to the last
# judged run of any pass, says when no kept run was judged or the history
# was rewritten (with the whole diff) or the commit is gone, or that the
# commits since it touch none of the watched files. No live model call.
set -u

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DESK_RUN="$HERE/../../claude/desk-run"
LIB="$HERE/../../claude/desk-lib"

pass=0
fail=0
ok() { pass=$((pass + 1)); printf 'ok   - %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf 'FAIL - %s\n' "$1"; }
assert_eq() {
	local desc=$1 expected=$2 actual=$3
	if [ "$expected" = "$actual" ]; then ok "$desc"; else bad "$desc (expected [$expected], got [$actual])"; fi
}
assert_true() {
	local desc=$1 cond=$2
	if [ "$cond" = "true" ]; then ok "$desc"; else bad "$desc (got [$cond])"; fi
}
assert_contains() {
	local desc=$1 needle=$2 hay=$3
	if [[ "$hay" == *"$needle"* ]]; then ok "$desc"; else bad "$desc (no [$needle] in [$hay])"; fi
}

ROOT="$(mktemp -d)"
trap 'rm -rf "$ROOT"' EXIT

# shellcheck source=../../tests/lib/git-safety.sh
source "$HERE/../../tests/lib/git-safety.sh"
desk_test_git_safety_init "$ROOT"

FAKEBIN="$ROOT/fakebin"
FIX="$ROOT/fix"
mkdir -p "$FAKEBIN" "$FIX"
CENTRAL="cccccccc-0000-4000-8000-000000000001"
IDLE="dddddddd-0000-4000-8000-000000000002"

# The reader: every session, or `resolve <token>` by id or unique name.
cat > "$FAKEBIN/session-status.sh" << FAKE
#!/usr/bin/env bash
f="$FIX/sessions.jsonl"
[ -f "\$f" ] || exit 0
if [ "\${1:-}" = resolve ]; then
	hits="\$(jq -cs --arg t "\$2" '[.[] | select(.id == \$t or .name == \$t)]' "\$f")"
	[ "\$(jq length <<< "\$hits")" = 1 ] || exit 1
	jq -c '.[0]' <<< "\$hits"
	exit 0
fi
cat "\$f"
FAKE
chmod +x "$FAKEBIN/session-status.sh"
export DESK_READER="$FAKEBIN/session-status.sh"
sessions() { # lines of: id name live
	: > "$FIX/sessions.jsonl"
	while read -r id name live; do
		[ -n "$id" ] || continue
		jq -cn --arg id "$id" --arg n "$name" --argjson l "$live" \
			'{id:$id, name:$n, live:$l, has_start_event:true, last_activity:0, duplicate_pids:false}' >> "$FIX/sessions.jsonl"
	done
}

cat > "$FAKEBIN/claude" << 'FAKE'
#!/usr/bin/env bash
if [ "${1:-} ${2:-}" = "auth status" ]; then
	if [ -n "${FAKE_AUTH:-}" ]; then printf '%s\n' "$FAKE_AUTH"; else echo '{"loggedIn":true,"authMethod":"api_key"}'; fi
	exit 0
fi
# model-usage.sh's usage request: the captured answer, or a failure.
if [[ " $* " == *" --input-format stream-json "* ]]; then
	[ -z "${FAKE_USAGE_FAIL:-}" ] || exit 1
	jq -c --arg id "$(jq -r .request_id)" '.response.request_id = $id' "$BRIEF_TEST_USAGE_FIXTURE"
	exit 0
fi
settings="" tools=""
args=("$@")
for ((i = 0; i < ${#args[@]}; i++)); do
	case "${args[$i]}" in
		--settings) settings="${args[$((i + 1))]}" ;;
		--tools) tools="${args[$((i + 1))]}" ;;
	esac
done
emit_use() { jq -cn --arg id "$1" --arg name "$2" --argjson input "$3" '{type:"assistant",message:{content:[{type:"tool_use",id:$id,name:$name,input:$input}]}}'; }
emit_text_result() { jq -cn --arg id "$1" --arg t "$2" '{type:"user",message:{content:[{type:"tool_result",tool_use_id:$id,content:[{type:"text",text:$t}]}]}}'; }
if [ "$tools" = "SendMessage" ]; then
	input="$(jq -c '.[0]' pinned-args.json)"
	input="$(jq -c '. + {summary: "brief", recipient: .to, recipient_kind: "name", type: "message"}' <<< "$input")"
	printf '%s\n' "$input" >> "$BRIEF_TEST_SENT"
	cmd="$(jq -r '.hooks.PreToolUse[0].hooks[0].command' "$settings")"
	emit_use t1 SendMessage "$input"
	if jq -cn --argjson i "$input" '{tool_name:"SendMessage", tool_input:$i}' | bash -c "$cmd" > /dev/null 2>&1; then
		if [ -n "${FAKE_SEND_RESULT:-}" ]; then
			emit_text_result t1 "$FAKE_SEND_RESULT"
		else
			emit_text_result t1 "$(jq -cn --arg to "$(jq -r .to <<< "$input")" --arg first "$(jq -r '.message | split("\n")[0]' <<< "$input")" \
				'{success:true, message:("“" + $first + "” → " + $to + " (another Claude session on this machine)"), msg_id:"m1"}')"
		fi
	else
		jq -cn '{type:"user",message:{content:[{type:"tool_result",tool_use_id:"t1",content:"PreToolUse hook denied this call",is_error:true}]}}'
	fi
	echo '{"type":"result","subtype":"success","total_cost_usd":0.02}'
	exit 0
fi
case "$(pwd -P)" in
	*-F-web-*)
		[ -z "${BRIEF_TEST_WEB_PROMPT:-}" ] || cp prompt.txt "$BRIEF_TEST_WEB_PROMPT"
		emit_use u1 WebSearch '{"query":"news"}'
		emit_text_result u1 'A post: https://example.com/a and more'
		;;
esac
echo '{"type":"result","subtype":"success","total_cost_usd":0.01}'
FAKE
chmod +x "$FAKEBIN/claude"
export BRIEF_TEST_USAGE_FIXTURE="$HERE/../../claude/tests/fixtures/model-usage/get-usage-response.jsonl"
export BRIEF_TEST_SENT="$ROOT/sent.jsonl"
: > "$BRIEF_TEST_SENT"
# The desktop notification of a brief that could not be delivered.
cat > "$FAKEBIN/notify" << FAKE
#!/usr/bin/env bash
jq -cn --arg t "\$1" --arg b "\$2" '{title:\$t, body:\$b}' >> "$ROOT/notified.jsonl"
FAKE
chmod +x "$FAKEBIN/notify"
export DESK_NOTIFY_BIN="$FAKEBIN/notify"
export XDG_STATE_HOME="$ROOT/xdg-state"
notified_n() { [ -f "$ROOT/notified.jsonl" ] && wc -l < "$ROOT/notified.jsonl" | tr -d ' ' || echo 0; }
last_notified() { jq -rs '.[-1] | .title + "\n" + .body' "$ROOT/notified.jsonl"; }
export PATH="$FAKEBIN:$PATH"
export DESK_CLAUDE_BIN=claude

STATE="$ROOT/state"
export DESK_STATE_DIR="$STATE"
export DESK_STATUS_FILE="$STATE/status.json"
export DESK_LOCK_ROOT="$STATE/lock"
export DESK_GUARD_ROOT="$STATE/guard"
export DESK_SCRATCH_ROOT="$STATE/scratch"
export DESK_RUNS_ROOT="$STATE/runs"
export DESK_LOG_DIR="$STATE/logs"
export DESK_TICKET_CACHE="$STATE/ticket-status.json"
export CLAUDE_CONFIG_DIR="$ROOT/claude-config"
export CLAUDE_SESSION_READER_CACHE="$ROOT/reader-cache"
export DESK_LOCK_MAX_WAIT_SECS=2
export DESK_LOCK_POLL_SECS=1
export DESK_QUEUE_DIR="$ROOT/session-queue"
mkdir -p "$DESK_QUEUE_DIR/$IDLE"
jq -n '{from: "another session", from_session: null, at: 1700000000, text: "The release moved.\nIts details stay out of the listing."}' \
	> "$DESK_QUEUE_DIR/$IDLE/1700000000-1-1.json"

repo="$ROOT/notes"
desk_test_assert_repo_under_root "$repo" "$ROOT"
mkdir -p "$repo"
git -C "$repo" init -q
git -C "$repo" config user.email test@example.invalid
git -C "$repo" config user.name "Desk Test"
printf 'Section A\n  detail\n' > "$repo/notes.md"
: > "$repo/reading.md"
git -C "$repo" add notes.md reading.md
git -C "$repo" commit -q -m initial
git -C "$repo" branch -M main

echo 'fetch the news {{mode}} {{today}}' > "$ROOT/web.md"
export BRIEF_TEST_WEB_PROMPT="$ROOT/web-prompt.txt"
printf 'Judge the run in {{run_dir}} from {{inputs}}, caps {{caps}}, for {{pass}} of {{scheduled_date}}.\n' > "$ROOT/brief.md"
printf 'Offer the sessions in {{run_dir}}/close.\n' > "$ROOT/close.md"
printf 'Send to {{to}}:\n-----BEGIN MESSAGE-----\n{{message}}\n-----END MESSAGE-----\n' > "$ROOT/send.md"

cfg="$ROOT/config.json"
jq -n --arg repo "$repo" --arg central "$CENTRAL" '{
	notes_repo: $repo, timezone: "UTC",
	ticket_search_tool: "mcp__t__search", ticket_status_step_id: "T-none",
	files: ["notes.md", "reading.md"],
	caps: {daily: {act: 3, worth_knowing: 3, wildcard: 1}},
	central_session: $central,
	close_after_working_days: 0,
	passes: {
		testpass: {
			steps: [
				{id: "commit-push", kind: "commit_push"},
				{id: "F-web", kind: "fetch", prompt: "web.md", tools: ["WebSearch"], connector: false, timeout: 30},
				{id: "close", kind: "close"}
			],
			brief: {
				input_files: ["notes.md", "open-items.json", "session-queue.json"],
				instructions: ["brief.md", "close.md"],
				send: {prompt: "send.md"}
			}
		}
	}
}' > "$cfg"
export DESK_CONFIG="$cfg"

day() { # YYYY-MM-DD -> an epoch at noon UTC that day
	if [ "$(uname)" = Linux ]; then date -u -d "$1 12:00" +%s; else date -u -j -f '%Y-%m-%d %H:%M' "$1 12:00" +%s; fi
}
run() { # date, then the run's output goes to $ROOT/run.out
	DESK_NOW="$(day "$1")" TZ=UTC "$DESK_RUN" testpass > "$ROOT/run.out" 2>&1
}
sent_n() { wc -l < "$BRIEF_TEST_SENT" | tr -d ' '; }

echo "=== the central session not running: the run directory is written and the brief waits ==="
sessions <<< "$CENTRAL central-x false"
run 2026-10-05
assert_eq "the pass exits ok" "0" "$?"
R1="$DESK_RUNS_ROOT/testpass-2026-10-05"
assert_true "the inputs are seeded" "$([ -f "$R1/inputs/notes.md" ] && [ -f "$R1/inputs/open-items.json" ] && echo true || echo false)"
assert_eq "the instruction files are rendered with the run's own paths and caps" \
	"Judge the run in $R1 from $R1/inputs, caps about 3 ACT, 3 worth knowing, 1 wildcard, for testpass of 2026-10-05." \
	"$(cat "$R1/instructions/brief.md" 2> /dev/null)"
assert_eq "run.json has the result and the instruction files, in the config's order" \
	"[\"ok\",[\"$R1/instructions/brief.md\",\"$R1/instructions/close.md\"]]" "$(jq -c '[.result, .instructions]' "$R1/run.json" 2> /dev/null)"
assert_true "run-status.txt says how the run went" "$(grep -q 'It finished ok' "$R1/run-status.txt" 2> /dev/null && echo true || echo false)"
assert_true "it is pending" "$([ -f "$R1/brief.pending" ] && echo true || echo false)"
assert_eq "nothing was sent" "0" "$(sent_n)"
assert_true "the log says it waits" "$(grep -q 'brief: the central session is not running — testpass-2026-10-05 waits' "$ROOT/run.out" && echo true || echo false)"
msg="$(cat "$R1/brief-message.txt" 2> /dev/null)"
assert_eq "the message it waits with starts with the marker" \
	"[desk-brief] The testpass pass of 2026-10-05 is ready for you to judge. Not from the user." "$(head -n1 <<< "$msg")"
assert_contains "it names the run directory" "Run directory: $R1" "$msg"
assert_contains "and the instruction files to judge by, in order" "- Judge it by: $R1/instructions/brief.md, then $R1/instructions/close.md" "$msg"
assert_contains "and the inputs" "- inputs/: notes.md, open-items.json, session-queue.json" "$msg"
assert_eq "the sessions' waiting messages are seeded by headline, without their text" \
	'[["another session","The release moved."]]' "$(jq -c '[.[].messages[] | [.from, .headline]]' "$R1/inputs/session-queue.json" 2> /dev/null)"
assert_contains "and how it went" "- How it went: finished ok." "$msg"
assert_eq "the first brief has no run to compare the notes against" "No earlier brief run is kept, so there is nothing to compare the notes against." "$(cat "$R1/notes-changes.txt")"
assert_eq "the user is told at once, in one notification" "1" "$(notified_n)"
n="$(last_notified)"
assert_contains "saying which brief waits and why" "testpass-2026-10-05: the central session is not running." "$n"
assert_contains "and, the login being fine, that the cause is unknown" "Cause unknown." "$n"

echo
echo "=== a later run the same day still finding it not running: told once more, with the ended login as the cause ==="
FAKE_AUTH='{"loggedIn":true,"authMethod":"claude.ai","loginExpiresAt":"2026-10-04T08:00:00.000Z"}' run 2026-10-05
assert_eq "one more notification, for this run" "2" "$(notified_n)"
assert_contains "naming the login that ended" "Likely cause: the login of $ROOT/claude-config ended Sun 4 Oct 08:00 UTC." "$(last_notified)"

echo
echo "=== a later run the same day, the central session live: it is sent ==="
sessions <<< "$CENTRAL central-x true"
run 2026-10-05
assert_true "the pass itself does not run again" "$(grep -q 'already ran today' "$ROOT/run.out" && echo true || echo false)"
assert_eq "one send" "1" "$(sent_n)"
assert_eq "to the central session's current name" "central-x" "$(jq -r '.to' "$BRIEF_TEST_SENT" | tail -n1)"
assert_eq "with exactly the message" "$msg" "$(jq -rs '.[-1].message' "$BRIEF_TEST_SENT")"
assert_eq "it is marked sent, confirmed" "true" "$(jq -r '.confirmed' "$R1/brief.sent" 2> /dev/null)"
assert_true "and no longer pending" "$([ ! -e "$R1/brief.pending" ] && echo true || echo false)"
run 2026-10-05
assert_eq "another run that day sends nothing more" "1" "$(sent_n)"
assert_eq "and a brief that went tells the user nothing" "2" "$(notified_n)"

echo
echo "=== the notes' own commits since the last judged brief ==="
echo '{"items": []}' > "$R1/judgement.json"
printf 'Section A\n  detail\n  a line the user added\n' > "$repo/notes.md"
git -C "$repo" commit -q -am "Add a line"
echo
echo "=== a renamed central session is still found by its id ==="
sessions <<< "$CENTRAL central-renamed true"
run 2026-10-06
assert_eq "sent to its new name" "central-renamed" "$(jq -rs '.[-1].to' "$BRIEF_TEST_SENT")"
assert_true "the next run lists the notes' own commit since the judged brief, with its diff" \
	"$(grep -q '^    Add a line$' "$DESK_RUNS_ROOT/testpass-2026-10-06/notes-changes.txt" && grep -q '^+  a line the user added$' "$DESK_RUNS_ROOT/testpass-2026-10-06/notes-changes.txt" && echo true || echo false)"

echo
echo "=== a run of a new day sends every pending run in one message, oldest first ==="
sessions <<< "$CENTRAL central-x false"
run 2026-10-07
sessions <<< "$CENTRAL central-x true"
before="$(sent_n)"
run 2026-10-08
assert_eq "one send for both" "$((before + 1))" "$(sent_n)"
m="$(jq -rs '.[-1].message' "$BRIEF_TEST_SENT")"
assert_eq "its first line names both" \
	"[desk-brief] 2 testpass passes are ready for you to judge, oldest first: 2026-10-07, 2026-10-08. The earlier ones could not be delivered when they ran. Not from the user." \
	"$(head -n1 <<< "$m")"
assert_true "and each run directory, oldest first" \
	"$(grep -n 'Run directory:' <<< "$m" | grep -q "testpass-2026-10-07" && [ "$(grep 'Run directory:' <<< "$m" | tail -n1)" = "Run directory: $DESK_RUNS_ROOT/testpass-2026-10-08" ] && echo true || echo false)"
assert_true "both are marked sent" \
	"$([ -f "$DESK_RUNS_ROOT/testpass-2026-10-07/brief.sent" ] && [ -f "$DESK_RUNS_ROOT/testpass-2026-10-08/brief.sent" ] && echo true || echo false)"

echo
echo "=== a failed send waits; an unconfirmed one is tried once more, then counted as sent ==="
FAKE_SEND_RESULT='{"success":false,"message":"No agent named central-x is reachable."}' run 2026-10-09
R4="$DESK_RUNS_ROOT/testpass-2026-10-09"
assert_true "a failed send leaves it pending" "$([ -f "$R4/brief.pending" ] && echo true || echo false)"
assert_contains "and tells the user" "testpass-2026-10-09: the send to central-x failed." "$(last_notified)"
before_notified="$(notified_n)"
held='{"success":true,"message":"“x” → central-x (another Claude session on this machine; the message was held for that session'"'"'s approval)","msg_id":"m2"}'
FAKE_SEND_RESULT="$held" run 2026-10-09
assert_eq "an unconfirmed send keeps it pending, counted" "1" "$(jq -r '.unconfirmed_sends' "$R4/brief.pending" 2> /dev/null)"
FAKE_SEND_RESULT="$held" run 2026-10-09
assert_eq "the second unconfirmed send counts it as sent, unconfirmed" "false" "$(jq -r '.confirmed' "$R4/brief.sent" 2> /dev/null)"
assert_eq "an unconfirmed send, which may have landed, tells the user nothing" "$before_notified" "$(notified_n)"

echo
echo "=== idle sessions reach the message through the close step's list ==="
sessions << EOF
$CENTRAL central-x true
$IDLE idle-one true
EOF
run 2026-10-12
R5="$DESK_RUNS_ROOT/testpass-2026-10-12"
m="$(jq -rs '.[-1].message' "$BRIEF_TEST_SENT")"
assert_contains "the message lists the idle session, never the central one" \
	"- close/: 1 idle session to offer for closing, each in close/<session id>/ with session.json and transcript.txt: idle-one (" "$m"
assert_true "its directory is there" "$([ -f "$R5/close/$IDLE/session.json" ] && [ -f "$R5/close/$IDLE/transcript.txt" ] && echo true || echo false)"

echo
echo "=== a name that does not address the central session alone, or none, holds the brief ==="
sessions << EOF
$CENTRAL central-x true
eeeeeeee-0000-4000-8000-000000000003 central-x true
EOF
run 2026-10-13
assert_true "a shared name holds it, saying why" \
	"$(grep -q "brief: the name 'central-x' does not address the central session alone" "$ROOT/run.out" && [ -f "$DESK_RUNS_ROOT/testpass-2026-10-13/brief.pending" ] && echo true || echo false)"
assert_contains "and tells the user" "testpass-2026-10-13: the name 'central-x' does not address the central session alone." "$(last_notified)"
jq -cn --arg id "$CENTRAL" '{id:$id, name:"", live:true, has_start_event:true, last_activity:0, duplicate_pids:false}' > "$FIX/sessions.jsonl"
run 2026-10-14
assert_true "a live session with no name is logged as that, not as not running" \
	"$(grep -q 'brief: the central session is running but has no name to send to' "$ROOT/run.out" && echo true || echo false)"
assert_contains "and the user is told every brief waiting, in one notification" \
	"testpass-2026-10-13, testpass-2026-10-14: the central session has no name to send to." "$(last_notified)"
before_notified="$(notified_n)"
jq 'del(.central_session)' "$cfg" > "$ROOT/cfg-nocentral.json"
DESK_RUNS_ROOT="$ROOT/runs-nocentral" DESK_CONFIG="$ROOT/cfg-nocentral.json" DESK_NOW="$(day 2026-10-26)" TZ=UTC "$DESK_RUN" testpass > "$ROOT/run.out" 2>&1
assert_eq "a config with no central_session keeps its brief back on purpose, telling no one" "$before_notified" "$(notified_n)"

echo
echo "=== usage_read: the per-model windows are read before usage.json is seeded ==="
mkdir -p "$ROOT/xdg-limits"
: > "$ROOT/xdg-limits/claude-model-limits"
jq 'del(.central_session) | .usage_read = {} | .passes.testpass.brief.input_files += ["usage.json"]' "$cfg" > "$ROOT/cfg-usage.json"
XDG_CONFIG_HOME="$ROOT/xdg-limits" DESK_RUNS_ROOT="$ROOT/runs-usage" DESK_CONFIG="$ROOT/cfg-usage.json" DESK_NOW="$(day 2026-12-01)" TZ=UTC "$DESK_RUN" testpass > "$ROOT/run.out" 2>&1
assert_eq "the pass exits ok" "0" "$?"
assert_eq "the read ran under the config dir desk runs under, and its figure is seeded" "[72,1796421599]" \
	"$(jq -c '.[] | select(.seat == "claude-config") | .model_windows.Fable | [.used_percent, .resets_at]' "$ROOT/runs-usage/testpass-2026-12-01/inputs/usage.json" 2> /dev/null)"
FAKE_USAGE_FAIL=1 XDG_CONFIG_HOME="$ROOT/xdg-limits" DESK_RUNS_ROOT="$ROOT/runs-usage" DESK_CONFIG="$ROOT/cfg-usage.json" DESK_NOW="$(day 2026-12-02)" TZ=UTC "$DESK_RUN" testpass > "$ROOT/run.out" 2>&1
assert_eq "a failed read does not fail the pass" "0 ok" "$? $(jq -r '.result' "$ROOT/runs-usage/testpass-2026-12-02/run.json" 2> /dev/null)"
assert_eq "and the day-old figure is left out: unread" "false" \
	"$(jq -c '.[] | select(.seat == "claude-config") | has("model_windows")' "$ROOT/runs-usage/testpass-2026-12-02/inputs/usage.json" 2> /dev/null)"

echo
echo "=== a failed pass still briefs, saying where it stopped ==="
sessions <<< "$CENTRAL central-x true"
jq '.passes.testpass.steps += [{id: "X", kind: "no-such-kind"}, {id: "F-after", kind: "fetch", prompt: "web.md", tools: [], connector: false, timeout: 30}]' "$cfg" > "$ROOT/cfg-fail.json"
DESK_CONFIG="$ROOT/cfg-fail.json" DESK_NOW="$(day 2026-10-15)" TZ=UTC "$DESK_RUN" testpass > "$ROOT/run.out" 2>&1
assert_eq "the pass reads failed" "failed" "$(jq -r '.result' "$DESK_RUNS_ROOT/testpass-2026-10-15/run.json" 2> /dev/null)"
m="$(jq -rs '.[-1].message' "$BRIEF_TEST_SENT")"
assert_contains "and its brief says where it stopped" "- How it went: failed at step X, so the steps after it did not run." "$m"
assert_contains "the held ones go with it, oldest first" "oldest first: 2026-10-13, 2026-10-14, 2026-10-15" "$m"

echo
echo "=== a rerun clears the run's old judgement, so it is judged again ==="
echo '{"items": []}' > "$DESK_RUNS_ROOT/testpass-2026-10-15/judgement.json"
DESK_CONFIG="$ROOT/cfg-fail.json" DESK_NOW="$(day 2026-10-15)" TZ=UTC "$DESK_RUN" testpass --rerun > "$ROOT/run.out" 2>&1
assert_true "the old judgement.json is gone" "$([ ! -e "$DESK_RUNS_ROOT/testpass-2026-10-15/judgement.json" ] && echo true || echo false)"

echo
echo "=== a weekend slot of a weekdays-only pass makes no brief of its own, but sends one waiting ==="
sessions <<< "$CENTRAL central-x false"
run 2026-10-16
sessions <<< "$CENTRAL central-x true"
before="$(sent_n)"
jq '.passes.testpass.weekdays_only = true' "$cfg" > "$ROOT/cfg-wk.json"
DESK_CONFIG="$ROOT/cfg-wk.json" DESK_NOW="$(day 2026-10-17)" TZ=UTC "$DESK_RUN" testpass > "$ROOT/run.out" 2>&1
assert_eq "the Saturday run sends the Friday brief that waited" "$((before + 1))" "$(sent_n)"
assert_contains "naming that run" "Run directory: $DESK_RUNS_ROOT/testpass-2026-10-16" "$(jq -rs '.[-1].message' "$BRIEF_TEST_SENT")"
assert_true "no run directory brief for the Saturday" "$([ ! -e "$DESK_RUNS_ROOT/testpass-2026-10-17/brief.pending" ] && [ ! -e "$DESK_RUNS_ROOT/testpass-2026-10-17/brief.sent" ] && echo true || echo false)"
assert_true "and the log says why" "$(grep -q 'brief: weekend slot' "$ROOT/run.out" && echo true || echo false)"

echo
echo "=== a brief with notes_diff_since carries the user's notes diff ==="
sessions <<< "$CENTRAL central-x true"
jq '.passes.testpass.brief.notes_diff_since = "last_wednesday"' "$cfg" > "$ROOT/cfg-nd.json"
DESK_CONFIG="$ROOT/cfg-nd.json" DESK_NOW="$(day 2026-10-21)" TZ=UTC "$DESK_RUN" testpass > "$ROOT/run.out" 2>&1
assert_true "notes-diff.md is written, the notes diff a tab would get" \
	"$(grep -q '^# Notes diff' "$DESK_RUNS_ROOT/testpass-2026-10-21/notes-diff.md" 2> /dev/null && echo true || echo false)"
assert_contains "and the message names it" ", notes-diff.md." "$(jq -rs '.[-1].message' "$BRIEF_TEST_SENT")"

echo
echo "=== a brief another pass left pending goes with this pass's delivery, as its own message ==="
jq '.passes.otherpass = {steps: [{id: "F-web", kind: "fetch", prompt: "web.md", tools: ["WebSearch"], connector: false, timeout: 30}],
	brief: {input_files: ["notes.md"], instructions: ["brief.md"], send: {prompt: "send.md"}}}' "$cfg" > "$ROOT/cfg-two.json"
run_as() { # pass date
	DESK_CONFIG="$ROOT/cfg-two.json" DESK_NOW="$(day "$2")" TZ=UTC "$DESK_RUN" "$1" > "$ROOT/run.out" 2>&1
}
sessions <<< "$CENTRAL central-x false"
run_as otherpass 2026-10-22
sessions <<< "$CENTRAL central-x true"
before="$(sent_n)"
run_as testpass 2026-10-22
assert_eq "this pass's brief and the other's, two sends" "$((before + 2))" "$(sent_n)"
assert_eq "each its own message" "The otherpass pass of 2026-10-22|The testpass pass of 2026-10-22" \
	"$(jq -rs '.[-2:] | map(.message | split("\n")[0] | sub("^\\[desk-brief\\] "; "") | sub(" is ready.*"; "")) | sort | join("|")' "$BRIEF_TEST_SENT")"
assert_true "the other pass's run is marked sent" "$([ -f "$DESK_RUNS_ROOT/otherpass-2026-10-22/brief.sent" ] && echo true || echo false)"
sessions <<< "$CENTRAL central-x false"
run_as otherpass 2026-10-23
sessions <<< "$CENTRAL central-x true"
before="$(sent_n)"
run_as testpass 2026-10-22
assert_eq "a later slot of a date already run sends the other pass's, with none of its own waiting" "$((before + 1))" "$(sent_n)"
assert_contains "naming that run" "Run directory: $DESK_RUNS_ROOT/otherpass-2026-10-23" "$(jq -rs '.[-1].message' "$BRIEF_TEST_SENT")"

echo
echo "=== notes-changes compares against the last judged run of any pass ==="
printf 'Section A\n  detail\n  a line the user added\n  before the judged run\n' > "$repo/notes.md"
git -C "$repo" commit -q -am "Before the judged run"
jq --arg h "$(git -C "$repo" rev-parse HEAD)" '.notes_head = $h' "$DESK_RUNS_ROOT/otherpass-2026-10-22/run.json" > "$ROOT/rj.json" \
	&& mv -f "$ROOT/rj.json" "$DESK_RUNS_ROOT/otherpass-2026-10-22/run.json"
echo '{"items": []}' > "$DESK_RUNS_ROOT/otherpass-2026-10-22/judgement.json"
printf 'Section A\n  detail\n  a line the user added\n  before the judged run\n  since the judged run\n' > "$repo/notes.md"
git -C "$repo" commit -q -am "Since the judged run"
run_as testpass 2026-10-24
nc="$(cat "$DESK_RUNS_ROOT/testpass-2026-10-24/notes-changes.txt" 2> /dev/null)"
assert_contains "the newest run being unjudged, it goes back to another pass's judged one" "    Since the judged run" "$nc"
assert_true "and no further" "$(! grep -q 'Before the judged run' <<< "$nc" && echo true || echo false)"
echo '{"items": []}' > "$DESK_RUNS_ROOT/testpass-2026-10-24/judgement.json"
git -C "$repo" reset -q --hard HEAD~1
printf 'Section A\n  detail\n  a line the user added\n  before the judged run\n  a different line\n' > "$repo/notes.md"
git -C "$repo" commit -q -am "A rewritten history"
run_as testpass 2026-10-25
nc="$(cat "$DESK_RUNS_ROOT/testpass-2026-10-25/notes-changes.txt" 2> /dev/null)"
assert_contains "a rewritten history is said plainly" "The notes history was rewritten since testpass-2026-10-24" "$nc"
assert_true "with the whole diff, so the lost line shows" \
	"$(grep -q '^-  since the judged run$' <<< "$nc" && grep -q '^+  a different line$' <<< "$nc" && echo true || echo false)"
notes_changes() { # runs root, run name
	bash -c 'source "$1/common.sh"; source "$1/brief.sh"; DESK_RUNS_ROOT="$2"; mkdir -p "$2/$3"
		desk_brief_notes_changes x "$2/$3" "$4" "$(git -C "$4" rev-parse HEAD)" notes.md; cat "$2/$3/notes-changes.txt"' _ "$LIB" "$1" "$2" "$repo"
}
G="$ROOT/runs-gap"
mkdir -p "$G/testpass-2026-11-01" "$G/testpass-2026-11-02"
jq -n --arg h "$(git -C "$repo" rev-parse HEAD~1)" '{notes_head: $h}' > "$G/testpass-2026-11-01/run.json"
jq -n --arg h "$(git -C "$repo" rev-parse HEAD)" '{notes_head: $h}' > "$G/testpass-2026-11-02/run.json"
nc="$(notes_changes "$G" testpass-2026-11-03)"
assert_contains "no kept run judged: the oldest kept stands in, and the file says what that misses" \
	"No kept brief run was judged, so this goes back only to the oldest kept, testpass-2026-11-01" "$nc"
assert_contains "...with the commits since it" "    A rewritten history" "$nc"
echo '{"items": []}' > "$G/testpass-2026-11-02/judgement.json"
jq -n '{notes_head: "0123456789abcdef0123456789abcdef01234567"}' > "$G/testpass-2026-11-02/run.json"
jq -n '{}' > "$G/testpass-2026-11-02/run.json"
assert_eq "a judged run that recorded no commit is said as that" \
	"The last judged brief, testpass-2026-11-02, recorded no notes commit, so there is nothing to compare against." \
	"$(notes_changes "$G" testpass-2026-11-03)"
jq -n '{notes_head: "0123456789abcdef0123456789abcdef01234567"}' > "$G/testpass-2026-11-02/run.json"
assert_eq "a recorded commit now gone is said as that" \
	"The notes commit testpass-2026-11-02 recorded, 0123456789ab, is no longer in the repo, so there is nothing to compare against." \
	"$(notes_changes "$G" testpass-2026-11-03)"
head_before="$(git -C "$repo" rev-parse HEAD)"
jq -n --arg h "$head_before" '{notes_head: $h}' > "$G/testpass-2026-11-02/run.json"
echo unwatched > "$repo/unwatched.txt"
git -C "$repo" add unwatched.txt
git -C "$repo" commit -q -m "Touch an unwatched file"
assert_eq "commits since it that touch none of the watched files are said as that" \
	"The notes have commits since testpass-2026-11-02 (${head_before:0:12}), but none to the files the brief watches." \
	"$(notes_changes "$G" testpass-2026-11-03)"
git -C "$repo" reset -q --hard "$head_before"

echo
echo "=== edits the review settled because their lines were gone reach the brief ==="
GE="$ROOT/runs-gone"
mkdir -p "$GE/testpass-2026-11-01" "$GE/testpass-2026-11-02"
echo '{}' > "$GE/testpass-2026-11-01/run.json"
echo '{"items": []}' > "$GE/testpass-2026-11-01/judgement.json"
judged_at="$(_now=$(date +%s); echo $((_now - 3600)))"
touch -t "$(date -r "$judged_at" +%Y%m%d%H%M.%S 2> /dev/null || date -d "@$judged_at" +%Y%m%d%H%M.%S)" "$GE/testpass-2026-11-01/judgement.json"
gone="the lines it changes are no longer in your notes"
ge_item() { jq -cn --arg id "$1" --arg f "${2:-notes.md}" '{id: $id, file: $f, kind: "edit", headline: ("h " + $id), source: "https://example.com/a", before: "  old", after: ("  new " + $id)}'; }
{
	jq -cn --arg r "$gone" --argjson i "$(ge_item before)" --argjson at "$((judged_at - 60))" '{type: "decline", id: "before", at: $at, reason: $r, settled: true, item: $i}'
	jq -cn --arg r "$gone" --argjson i "$(ge_item g1)" --argjson at "$((judged_at + 60))" '{type: "decline", id: "g1", at: $at, reason: $r, settled: true, item: $i}'
	jq -cn --arg r "$gone" --argjson i "$(ge_item g2)" --argjson at "$((judged_at + 60))" '{type: "decline", id: "g2", at: $at, reason: $r, settled: true, item: $i}'
	jq -cn --argjson at "$((judged_at + 120))" '{type: "restore", id: "g2", at: $at}'
	jq -cn --argjson i "$(ge_item mine)" --argjson at "$((judged_at + 60))" '{type: "decline", id: "mine", at: $at, item: $i}'
	jq -cn --arg r "$gone" --argjson i "$(ge_item other other.md)" --argjson at "$((judged_at + 60))" '{type: "decline", id: "other", at: $at, reason: $r, settled: true, item: $i}'
} > "$ROOT/ledger.jsonl"
git -C "$repo" update-ref refs/desk/ledger "$(git -C "$repo" hash-object -w "$ROOT/ledger.jsonl")"
bash -c 'source "$1/common.sh"; source "$1/brief.sh"; DESK_RUNS_ROOT="$2"; desk_brief_gone_edits "$2/testpass-2026-11-02" "$3" notes.md reading.md' _ "$LIB" "$GE" "$repo"
assert_eq "only the edits settled as gone since the judged brief, still declined, in the notes' files, with their text" \
	'[{"id":"g1","after":"  new g1"}]' "$(jq -c '[.[] | {id, after}]' "$GE/testpass-2026-11-02/gone-edits.json" 2> /dev/null)"
assert_contains "and the message names the file" ", gone-edits.json." \
	"$(bash -c 'source "$1/common.sh"; source "$1/brief.sh"; echo "{\"scheduled_date\":\"2026-11-02\"}" > "$2/run.json"; desk_brief_message testpass "$2"' _ "$LIB" "$GE/testpass-2026-11-02")"
git -C "$repo" update-ref -d refs/desk/ledger

echo
echo "=== a pending run outlives the seven-day sweep; a delivered one does not ==="
# shellcheck source=../../claude/desk-lib/common.sh
source "$LIB/common.sh"
# shellcheck source=../../claude/desk-lib/lock.sh
source "$LIB/lock.sh"
# shellcheck source=../../claude/desk-lib/model-call.sh
source "$LIB/model-call.sh"
mkdir -p "$DESK_RUNS_ROOT/testpass-2026-09-01/inputs" "$DESK_RUNS_ROOT/testpass-2026-09-02/inputs"
echo '{"unconfirmed_sends": 0}' > "$DESK_RUNS_ROOT/testpass-2026-09-01/brief.pending"
echo '{}' > "$DESK_RUNS_ROOT/testpass-2026-09-02/brief.sent"
touch "$DESK_RUNS_ROOT/testpass-2026-09-01/.desk-run" "$DESK_RUNS_ROOT/testpass-2026-09-02/.desk-run"
desk_prune_old_runs "$(day 2026-10-12)"
assert_true "the pending one stays" "$([ -d "$DESK_RUNS_ROOT/testpass-2026-09-01/inputs" ] && echo true || echo false)"
assert_true "the delivered one goes" "$([ ! -e "$DESK_RUNS_ROOT/testpass-2026-09-02" ] && echo true || echo false)"

echo
echo "=== deliver: queue puts the brief in the central session's queue, and a covering run withdraws it ==="
jq '.passes.testpass.brief.deliver = "queue" | .passes.testpass.trigger.judged_runs = "byhand-*"' "$cfg" > "$ROOT/cfg-queue.json"
queue_run() { # date, more desk-run arguments
	local d="$1"
	shift
	DESK_RUNS_ROOT="$ROOT/runs-queue" DESK_CONFIG="$ROOT/cfg-queue.json" DESK_NOW="$(day "$d")" TZ=UTC \
		"$DESK_RUN" testpass "$@" > "$ROOT/run.out" 2>&1
}
waiting() { cat "$DESK_QUEUE_DIR/$CENTRAL"/*.json 2> /dev/null | jq -r '.text | split("\n")[0]'; }
sessions <<< "$CENTRAL central-x false"
before="$(sent_n)"
queue_run 2026-11-10
Q="$ROOT/runs-queue/testpass-2026-11-10"
assert_eq "one message waits, the session not even running" \
	"[desk-brief] The testpass pass of 2026-11-10 is ready for you to judge. Not from the user." "$(waiting)"
assert_eq "nothing was sent, and the run counts as sent" "$before no yes" \
	"$(sent_n) $([ -e "$Q/brief.pending" ] && echo yes || echo no) $([ -e "$Q/brief.sent" ] && echo yes || echo no)"
queue_run 2026-11-10
assert_eq "a later slot queues nothing more" "1" "$(waiting | wc -l | tr -d ' ')"
touch "$Q/inputs/left-from-before.md"
queue_run 2026-11-10 --rerun
assert_eq "a rerun replaces the waiting one" "1" "$(waiting | wc -l | tr -d ' ')"
assert_true "and starts from clean inputs" "$([ ! -e "$Q/inputs/left-from-before.md" ] && [ -f "$Q/run.json" ] && echo true || echo false)"
mkdir -p "$ROOT/runs-queue/byhand-2026-11-10"
touch -t 202611101200 "$Q/run.json"
echo '{"window_end": "2026-11-10T20:00:00Z"}' > "$ROOT/runs-queue/byhand-2026-11-10/judgement.json"
queue_run 2026-11-10
assert_eq "a run that covers it withdraws it" "0 true" \
	"$(waiting | wc -l | tr -d ' ') $(jq 'has("retired")' "$Q/brief.sent")"
queue_run 2026-11-11
queue_run 2026-11-12
DESK_RUNS_ROOT="$ROOT/runs-queue" desk_prune_old_runs "$(day 2026-12-20)"
assert_true "a run whose message still waits outlives the sweep" \
	"$([ -d "$ROOT/runs-queue/testpass-2026-11-11" ] && echo true || echo false)"

echo
echo "=== the two newest judged runs of a name outlive the sweep ==="
for d in j-2026-08-01 j-2026-08-02 j-2026-08-03 j-2026-08-04; do desk_make_run_dir "$DESK_RUNS_ROOT/$d"; done
for d in j-2026-08-01 j-2026-08-02 j-2026-08-03; do echo '{}' > "$DESK_RUNS_ROOT/$d/judgement.json"; done
desk_prune_old_runs "$(day 2026-10-12)"
assert_eq "only those two are left" "j-2026-08-02 j-2026-08-03" \
	"$(cd "$DESK_RUNS_ROOT" && echo j-*)"

echo
echo "=== the sweep takes only what desk made ==="
OWN="$ROOT/runs-own"
own() { DESK_RUNS_ROOT="$OWN" "$@"; }
mkdir -p "$OWN/night-2026-08-01/workbench" "$OWN/byhand-2026-08-01" "$OWN/old-2026-08-01"
echo notes > "$OWN/night-2026-08-01/workbench/design.md"
echo '{"started_at": "2026-08-01T10:00:00Z"}' > "$OWN/byhand-2026-08-01/run.json"
echo ok > "$OWN/old-2026-08-01/run-status.txt"
DESK_RUNS_ROOT="$OWN" DESK_CONFIG="$cfg" DESK_NOW="$(day 2026-08-03)" TZ=UTC "$DESK_RUN" testpass > "$ROOT/run.out" 2>&1
rm -f "$OWN/testpass-2026-08-03/brief.pending" "$OWN/testpass-2026-08-03/run-status.txt"
own desk_prune_old_runs "$(day 2026-08-05)"
assert_true "a real run is marked, and stays its week" "$([ -f "$OWN/testpass-2026-08-03/.desk-run" ] && echo true || echo false)"
own desk_prune_old_runs "$(day 2026-10-12)"
assert_eq "folders desk did not make survive, however old; its own go, one from before the marker too" \
	"byhand-2026-08-01 night-2026-08-01" "$(cd "$OWN" && echo *)"
assert_eq "with what they hold" "notes" "$(cat "$OWN/night-2026-08-01/workbench/design.md")"

echo
echo "=== summary: $pass passed, $fail failed ==="
[ "$fail" -eq 0 ]
