#!/usr/bin/env bash
# The daily login check (claude/desk-lib/login.sh), through desk-run: riding
# on the follow pass, and on any other pass. One fake `claude` answers `auth
# status` per config dir and plays the pinned send, running its deny hook;
# the reader is a fake whose sessions each case writes; the desktop
# notification is a recorder. Covers: nothing until the last week; one
# message and one notification naming each dir due, once a day per dir; an
# ended login, a logged-out one and one whose end cannot be read; a cached
# reading a /login has overtaken; the notification alone when the central
# session cannot be reached, and a retry the same day when nothing reached
# the user or the send went unconfirmed; no check on a dry run or without
# `login_check`. No live model call.
set -u

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DESK_RUN="$HERE/../../claude/desk-run"

pass=0
fail=0
ok() { pass=$((pass + 1)); printf 'ok   - %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf 'FAIL - %s\n' "$1"; }
assert_eq() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (expected [$2], got [$3])"; fi; }
assert_contains() { if [[ "$3" == *"$2"* ]]; then ok "$1"; else bad "$1 (no [$2] in [$3])"; fi; }

ROOT="$(mktemp -d)"
trap 'rm -rf "$ROOT"' EXIT
FAKEBIN="$ROOT/fakebin"
FIX="$ROOT/fix"
mkdir -p "$FAKEBIN" "$FIX" "$ROOT/seat-a" "$ROOT/seat-b"
CENTRAL="cccccccc-0000-4000-8000-000000000001"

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
central_live() { # true|false
	jq -cn --arg id "$CENTRAL" --argjson l "$1" '{id:$id, name:"central-x", live:$l, has_start_event:true, last_activity:0, duplicate_pids:false}' > "$FIX/sessions.jsonl"
}

# `auth status` prints $FIX/auth-<config dir name>; a send records what it
# sent after the deny hook passes it.
cat > "$FAKEBIN/claude" << FAKE
#!/usr/bin/env bash
if [ "\${1:-} \${2:-}" = "auth status" ]; then
	echo "\${CLAUDE_CONFIG_DIR##*/}" >> "$ROOT/lookups"
	cat "$FIX/auth-\${CLAUDE_CONFIG_DIR##*/}" 2> /dev/null
	exit 0
fi
settings=""
args=("\$@")
for ((i = 0; i < \${#args[@]}; i++)); do [ "\${args[\$i]}" = --settings ] && settings="\${args[\$((i + 1))]}"; done
input="\$(jq -c '.[0] + {summary: "login"}' pinned-args.json)"
cmd="\$(jq -r '.hooks.PreToolUse[0].hooks[0].command' "\$settings")"
jq -cn --argjson i "\$input" '{type:"assistant",message:{content:[{type:"tool_use",id:"t1",name:"SendMessage",input:\$i}]}}'
if jq -cn --argjson i "\$input" '{tool_name:"SendMessage", tool_input:\$i}' | bash -c "\$cmd" > /dev/null 2>&1; then
	printf '%s\n' "\$input" >> "$ROOT/sent.jsonl"
	jq -cn --arg to "\$(jq -r .to <<< "\$input")" --arg first "\$(jq -r '.message | split("\n")[0]' <<< "\$input")" \
		'{type:"user",message:{content:[{type:"tool_result",tool_use_id:"t1",content:[{type:"text",text:({success:true, message:("“" + \$first + "” → " + \$to + (if env.FAKE_SEND_HELD then " (the message was held for that session'"'"'s approval)" else "" end)), msg_id:"m1"} | tojson)}]}]}}'
fi
echo '{"type":"result","subtype":"success","total_cost_usd":0.01}'
FAKE
chmod +x "$FAKEBIN/claude"
cat > "$FAKEBIN/notify" << FAKE
#!/usr/bin/env bash
jq -cn --arg t "\$1" --arg b "\$2" '{title:\$t, body:\$b}' >> "$ROOT/notified.jsonl"
[ ! -e "$ROOT/notify-fails" ]
FAKE
chmod +x "$FAKEBIN/notify"
export PATH="$FAKEBIN:$PATH" DESK_CLAUDE_BIN=claude DESK_NOTIFY_BIN="$FAKEBIN/notify"
export DESK_STATE_DIR="$ROOT/state" DESK_STATUS_FILE="$ROOT/state/status.json" DESK_LOCK_ROOT="$ROOT/state/lock"
export DESK_SCRATCH_ROOT="$ROOT/state/scratch" DESK_RUNS_ROOT="$ROOT/state/runs" DESK_LOG_DIR="$ROOT/state/logs"
export XDG_STATE_HOME="$ROOT/xdg-state" CLAUDE_CONFIG_DIR="$ROOT/seat-a" TZ=UTC

printf 'Send to {{to}}:\n-----BEGIN MESSAGE-----\n{{message}}\n-----END MESSAGE-----\n' > "$ROOT/send.md"
cfg="$ROOT/config.json"
jq -n --arg central "$CENTRAL" '{
	notes_repo: "/nonexistent", files: [], central_session: $central, login_check: {},
	passes: {
		follow: {kind: "follow", send: {prompt: "send.md"}},
		testpass: {steps: [], brief: {instructions: ["brief.md"], send: {prompt: "send.md"}}}
	}
}' > "$cfg"
export DESK_CONFIG="$cfg"

NOW=1900000000
utc() { if [ "$(uname)" = Linux ]; then date -u -d "@$1" "$2"; else date -u -r "$1" "$2"; fi; }
iso() { utc "$1" +%Y-%m-%dT%H:%M:%S.000Z; }
ends() { # dir name, seconds from NOW
	printf '{"loggedIn":true,"authMethod":"claude.ai","email":"someone@example.invalid","loginExpiresAt":"%s"}\n' "$(iso $((NOW + $2)))" > "$FIX/auth-$1"
}
run() { # [pass [args]] — at $NOW plus $AT seconds; the follow pass, which follows nothing here, by default
	DESK_NOW=$((NOW + ${AT:-0})) "$DESK_RUN" "${1:-follow}" "${@:2}" > "$ROOT/run.out" 2>&1
}
count() { [ -f "$1" ] && wc -l < "$1" | tr -d ' ' || echo 0; }
sent_n() { count "$ROOT/sent.jsonl"; }
notified_n() { count "$ROOT/notified.jsonl"; }
last_sent() { jq -rs '.[-1].message' "$ROOT/sent.jsonl"; }
last_notified() { jq -rs '.[-1] | .title + "\n" + .body' "$ROOT/notified.jsonl"; }
reset() { rm -rf "$ROOT/state" "$ROOT/xdg-state" "$ROOT/sent.jsonl" "$ROOT/notified.jsonl" "$ROOT/lookups" "$ROOT/notify-fails"; }

echo "=== a login more than a week off: nothing ==="
reset
central_live true
ends seat-a $((8 * 86400))
run
assert_eq "the follow pass exits ok" 0 "$?"
assert_eq "nothing sent" 0 "$(sent_n)"
assert_eq "no notification" 0 "$(notified_n)"
AT=600 run
assert_eq "a run soon after answers from the cache" 1 "$(count "$ROOT/lookups")"

echo
echo "=== within the week: one message and one notification, once a day ==="
reset
ends seat-a $((5 * 86400 + 3600))
run
assert_eq "one message to the central session" 1 "$(sent_n)"
m="$(last_sent)"
assert_eq "it says it is from desk's scheduled check" \
	"[desk-login] Sent by desk's daily login check, not typed by the user." "$(head -n1 <<< "$m")"
assert_contains "it names the dir, the end in local time, and how far off" \
	"- $ROOT/seat-a: the login ends $(utc $((NOW + 5 * 86400 + 3600)) '+%a %e %b %H:%M UTC' | tr -s ' '), in 5 days." "$m"
assert_contains "and how to renew it" "/login in a session of that account renews its login." "$m"
assert_eq "one notification" 1 "$(notified_n)"
assert_contains "naming the dir too" "$ROOT/seat-a: the login ends" "$(last_notified)"
assert_eq "the account's email goes nowhere" "" "$(grep -rl example.invalid "$ROOT/state" "$ROOT/xdg-state" "$ROOT/sent.jsonl" "$ROOT/notified.jsonl" 2> /dev/null)"
AT=7200 run
assert_eq "a later run the same day sends nothing more" "1 1" "$(sent_n) $(notified_n)"
AT=86400 run
assert_eq "the next day it comes again" "2 2" "$(sent_n) $(notified_n)"
assert_contains "a day nearer" "in 4 days." "$(last_sent)"

echo
echo "=== every dir due goes in the one message: ended, logged out, unreadable ==="
reset
jq --arg a "$ROOT/seat-a" --arg b "$ROOT/seat-b" --arg c "$ROOT/seat-c" --arg d "$ROOT/seat-d" \
	'.login_check = {config_dirs: [$a, $b, $c, $d]}' "$cfg" > "$ROOT/cfg-dirs.json"
ends seat-a -3600
echo '{"loggedIn":false,"authMethod":"none"}' > "$FIX/auth-seat-b"
echo '{"loggedIn":true,"authMethod":"claude.ai"}' > "$FIX/auth-seat-c"
ends seat-d $((30 * 86400))
DESK_CONFIG="$ROOT/cfg-dirs.json" run
m="$(last_sent)"
assert_eq "one message" 1 "$(sent_n)"
assert_contains "an ended login" "- $ROOT/seat-a: the login ended " "$m"
assert_contains "a logged-out one" "- $ROOT/seat-b: not logged in." "$m"
assert_contains "one whose end cannot be read, saying why" \
	"- $ROOT/seat-c: when the login ends could not be read (claude auth status has no loginExpiresAt" "$m"
assert_eq "a login far off is left out" "" "$(grep "seat-d" <<< "$m")"
DESK_CONFIG="$ROOT/cfg-dirs.json" AT=600 run
assert_eq "the unreadable one too is said once a day at most" 1 "$(sent_n)"

echo
echo "=== a cached reading a /login has since overtaken is checked before warning ==="
reset
ends seat-a $((3 * 86400))
mkdir -p "$ROOT/xdg-state/claude"
printf '%s login %s\n' "$NOW" "$((NOW + 3 * 86400))" > "$ROOT/xdg-state/claude/login-expiry-seat-a"
ends seat-a $((28 * 86400))
AT=60 run
assert_eq "nothing sent" "0 0" "$(sent_n) $(notified_n)"
assert_eq "the cached end was looked up again" 1 "$(count "$ROOT/lookups")"

echo
echo "=== the central session out of reach: the notification alone, and that is enough for the day ==="
reset
central_live false
ends seat-a $((2 * 86400))
run
assert_eq "nothing sent, one notification" "0 1" "$(sent_n) $(notified_n)"
assert_contains "the log says why" "login check: the central session cannot be addressed (not running)" "$(cat "$ROOT/run.out")"
AT=600 run
assert_eq "not again that day" 1 "$(notified_n)"

echo
echo "=== nothing reached the user: the next run tries again ==="
reset
central_live false
: > "$ROOT/notify-fails"
ends seat-a $((2 * 86400))
run
assert_contains "the log says so" "login check: nothing reached the user" "$(cat "$ROOT/run.out")"
rm -f "$ROOT/notify-fails"
AT=600 run
assert_eq "the next run notifies" 2 "$(notified_n)"
AT=1200 run
assert_eq "and then not again that day" 2 "$(notified_n)"

echo
echo "=== an unconfirmed send, with no notification shown either, is not enough: the next run tries again ==="
reset
central_live true
: > "$ROOT/notify-fails"
ends seat-a $((2 * 86400))
FAKE_SEND_HELD=1 run
assert_contains "the log says the send went unconfirmed" "login check: the send to central-x ran but was not confirmed" "$(cat "$ROOT/run.out")"
assert_contains "and that nothing reached the user" "login check: nothing reached the user" "$(cat "$ROOT/run.out")"
rm -f "$ROOT/notify-fails"
AT=600 run
assert_eq "the next run sends again" 2 "$(sent_n)"

echo
echo "=== the check rides on any pass with login_check, never on a dry run, and on none without ==="
reset
central_live true
ends seat-a $((2 * 86400))
run follow --dry-run
assert_eq "a dry run of the follow pass looks nothing up" 0 "$(count "$ROOT/lookups")"
rm -f "$ROOT/lookups"
jq 'del(.login_check)' "$cfg" > "$ROOT/cfg-off.json"
DESK_CONFIG="$ROOT/cfg-off.json" run
DESK_CONFIG="$ROOT/cfg-off.json" run testpass
assert_eq "without login_check no pass looks anything up" 0 "$(count "$ROOT/lookups")"
run testpass
assert_eq "with it, another pass checks too, before it stops on its config" "1 1" "$(sent_n) $(notified_n)"

echo
echo "=== summary: $pass passed, $fail failed ==="
[ "$fail" -eq 0 ]
