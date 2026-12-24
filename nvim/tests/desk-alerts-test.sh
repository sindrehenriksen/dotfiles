#!/usr/bin/env bash
# claude/desk-alerts: the desk surface's alerts tile from Slack, against a
# fake claude that answers each pinned read from fixtures shaped like the
# Slack connector's results. Every name, id and text in them is invented.
set -u

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ALERTS="$HERE/../../claude/desk-alerts"

pass=0
fail=0
ok() { pass=$((pass + 1)); printf 'ok   - %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf 'FAIL - %s\n' "$1"; }
assert_eq() {
	local desc=$1 expected=$2 actual=$3
	if [ "$expected" = "$actual" ]; then ok "$desc"; else bad "$desc (expected [$expected], got [$actual])"; fi
}

ROOT="$(mktemp -d)"
trap 'rm -rf "$ROOT"' EXIT
DIR="$ROOT/surface"
FIX="$ROOT/fix"
FAKEBIN="$ROOT/bin"
mkdir -p "$DIR" "$FIX" "$FAKEBIN" "$ROOT/claude-config"
export ALERTS_TEST_FIX="$FIX"
export DESK_ALERTS_CONFIG_DIR="$ROOT/claude-config"
export DESK_CLAUDE_BIN="$FAKEBIN/claude"

# claude: each `<tool> <arguments>` line of the prompt, plus $FAKE_EXTRA, is
# a read; the PreToolUse hook from --settings is run on it, and one it lets
# through is answered from $FIX/<kind>-<channel>[-<ts>].txt, wrapped as
# the connector wraps it. Every read is logged to $FIX/reads.jsonl, every
# call's argv to $FIX/argv.txt.
cat > "$FAKEBIN/claude" << 'FAKE'
#!/usr/bin/env bash
settings="" allowed="" prompt="${*: -1}"
args=("$@")
for ((i = 0; i < ${#args[@]}; i++)); do
	case "${args[$i]}" in
		--settings) settings="${args[$((i + 1))]}" ;;
		--allowedTools) allowed="${args[$((i + 1))]}" ;;
	esac
done
printf '%s\n' "$*" | sed 's/ -- .*//' >> "$ALERTS_TEST_FIX/argv.txt"
printf '%s\n' "$allowed" >> "$ALERTS_TEST_FIX/allowed.txt"
jq -r '.allowedMcpServers[0].serverUrl' "$settings" >> "$ALERTS_TEST_FIX/servers.txt"
cmd="$(jq -r '.hooks.PreToolUse[0].hooks[0].command' "$settings")"
emit_use() { jq -cn --arg id "$1" --arg name "$2" --argjson input "$3" '{type:"assistant",message:{content:[{type:"tool_use",id:$id,name:$name,input:$input}]}}'; }
emit_result() { jq -cn --arg id "$1" --arg t "$2" --argjson e "$3" '{type:"user",message:{content:[{type:"tool_result",tool_use_id:$id,content:[{type:"text",text:$t}],is_error:$e}]}}'; }
n=0
while IFS= read -r line; do
	n=$((n + 1))
	tool="${line%% *}"
	input="${line#* }"
	emit_use "r$$-$n" "$tool" "$input"
	jq -cn --arg t "$tool" --argjson i "$input" '{tool: $t, input: $i}' >> "$ALERTS_TEST_FIX/reads.jsonl"
	key="$(jq -r '[.channel_id, (.message_ts // empty)] | join("-")' <<< "$input")"
	if ! jq -cn --arg t "$tool" --argjson i "$input" '{tool_name:$t, tool_input:$i}' | bash -c "$cmd" > /dev/null 2>&1; then
		emit_result "r$$-$n" "PreToolUse hook denied this call" true
		printf '%s\n' "$input" >> "$ALERTS_TEST_FIX/denied.jsonl"
	elif [[ "$tool" == *get_reactions ]] && [ -f "$ALERTS_TEST_FIX/reactions-$key.txt" ]; then
		emit_result "r$$-$n" "$(jq -Rsc '{result: .}' "$ALERTS_TEST_FIX/reactions-$key.txt")" false
	elif [[ "$tool" == *read_thread ]] && [ -f "$ALERTS_TEST_FIX/thread-$key.txt" ]; then
		emit_result "r$$-$n" "$(jq -Rsc '{messages: ., pagination_info: "There are no more messages in this thread.\n"}' "$ALERTS_TEST_FIX/thread-$key.txt")" false
	elif [[ "$tool" == *read_channel ]] && [ -f "$ALERTS_TEST_FIX/channel-$key.txt" ]; then
		emit_result "r$$-$n" "$(jq -Rsc '{messages: ., pagination_info: "There are more messages available."}' "$ALERTS_TEST_FIX/channel-$key.txt")" false
	else
		emit_result "r$$-$n" "channel_not_found" true
	fi
done < <(grep -E '^mcp__[A-Za-z0-9_]+ \{' <<< "$prompt"; [ -z "${FAKE_EXTRA:-}" ] || printf '%s\n' "$FAKE_EXTRA")
echo '{"type":"result","subtype":"success","total_cost_usd":0.01}'
FAKE
chmod +x "$FAKEBIN/claude"

NOW=1797320000
export DESK_NOW=$NOW
ts() { printf '%s.%06d' "$((NOW - $1))" "${2:-100}"; } # seconds ago [micros]
msg() { # who uid ts body-lines...
	local who=$1 uid=$2 t=$3
	shift 3
	printf '=== Message from %s <%s@example.test> (%s) at 2026-12-15 08:00:00 CET === \nMessage TS: %s\n' "$who" "${who// /.}" "$uid" "$t"
	printf '> %s\n' "$@"
	printf '\n'
}
reply() { # n of who ts body
	printf -- '--- Reply %s of %s ---\nFrom: %s <bot@example.test> (UOPSBOT01)\nTime: 2026-12-15 08:00:00 CET\nMessage TS: %s\n> %s\n\n' "$1" "$2" "$3" "$4" "$5"
}

A1="$(ts 3600)"     # a monitor alert, being fixed, with a thread
A2="$(ts 7200)"     # an application error alert, nobody on it
A3="$(ts 10800)"    # a monitor alert, done
A4="$(ts 900000)"   # older than the week
A5="$(ts 4000)"     # a Service Health incident, its resource a subscription id
SUB=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee
CH=CALERTSAA
CH2=CALERTSBB
write_channel() { # reactions on A1
	{
		printf 'Channel: #alerts (%s)\n\n' "$CH"
		msg "Alert Bot" UALERTBOT "$(ts 600)" ":warning: *[Api] Errors (prod, last 24h): 3 warning types*" "• 2× some.module (handler)"
		msg "Alert Bot" UALERTBOT "$(ts 1800)" "<!channel> <@UDEVONE01|Dev One> this alert looks big: things are slow. React to the alert to claim it."
		msg "Slackbot" USLACKBOT "$(ts 2000)" "" "Reactions: check (1)" "Files: Mail copy (ID: F0000000001, text/html, 25.0 KB)"
		msg "Alert Bot" UALERTBOT "$A1" ":large_yellow_circle: *api-latency-prod* fired (api-prod)" "*Severity:* sev2" \
			"Thread: 2 replies (latest: 2026-12-15 08:10:00 CET)" "Reactions: $1"
		msg "Alert Bot" UALERTBOT "$A5" ":red_circle: *svc-health-incident-prod* fired ($SUB)" "*Severity:* sev1"
		msg "Alert Bot" UALERTBOT "$(ts 4500)" ":large_blue_circle: *svc-health-advisory-prod* fired ($SUB)"
		msg "Alert Bot" UALERTBOT "$(ts 4600)" ":large_blue_circle: *cert-expiry-prod* fired (vault-prod)" "*Severity:* sev4"
		msg "Alert Bot" UALERTBOT "$(ts 5000)" ":white_circle: *Azure Service Health incident, Front Door*"
		msg "Alert Bot" UALERTBOT "$A2" ":rotating_light: *Importer error in prod*" "*Function*" "import_rows"
		msg "Alert Bot" UALERTBOT "$A3" ":large_yellow_circle: *queue-depth-prod* fired (queue-prod)" "Reactions: eyes (1), check (2)"
		msg "Alert Bot" UALERTBOT "$A4" ":large_yellow_circle: *disk-prod* fired (vm-prod)"
	} > "$FIX/channel-$CH.txt"
}
write_channel "eyes (1), hammer_and_wrench (1)"
{
	printf 'Channel: #alerts (%s)\n\n=== THREAD PARENT MESSAGE ===\nFrom: Alert Bot <a@example.test> (UALERTBOT)\nTime: 2026-12-15 07:00:00 CET\nMessage TS: %s\n> :large_yellow_circle: *api-latency-prod* fired (api-prod)\n\n=== THREAD REPLIES (2 of 2 replies) ===\n\n' "$CH" "$A1"
	reply 1 2 "Alert Bot" "$(ts 3500)" "<!channel> this alert looks big. Judged to affect users — no."
	reply 2 2 "Ops Bot" "$(ts 3000)" ":warning: *[Api] Ops bot (prod): the database was failing over; requests queued for <http://status.example.test|four minutes>*"
} > "$FIX/thread-$CH-$A1.txt"
printf 'Reactions on message:\n\n:eyes: × 1 — Dev One (UDEVONE01)\n:hammer_and_wrench: × 1 — Dev Two (UDEVTWO02)' > "$FIX/reactions-$CH-$A1.txt"
printf 'Reactions on message:\n\n:eyes: × 1 — Dev One (UDEVONE01)\n:check: × 2 — Dev Three (UDEVTHR03), Dev One (UDEVONE01)' > "$FIX/reactions-$CH-$A3.txt"
cat > "$DIR/settings.json" << EOF
{"alerts": {"channels": ["$CH", "$CH2"], "workspaceUrl": "https://team.example.test/"}}
EOF

run() { : > "$FIX/reads.jsonl"; : > "$FIX/argv.txt"; "$ALERTS" --dir "$DIR" 2> "$ROOT/err.txt"; }
newest() { jq -r ".health.alerts.newest | $1" "$DIR/alerts.json"; }

echo "=== the first run: a channel read, then the reactions and threads it shows ==="
out="$(run)"
rc=$?
assert_eq "a channel whose read failed makes the run fail" "1" "$rc"
assert_eq "two calls: the channels, then what they showed" "2" "$(jq '.calls' <<< "$out")"
assert_eq "the first reads both channels, for their newest messages" \
	"$CH $CH2" "$(jq -r 'select(.tool | endswith("read_channel")) | .input.channel_id' "$FIX/reads.jsonl" | head -2 | tr '\n' ' ' | sed 's/ $//')"
assert_eq "the second reads the reactions on the alerts that have any, and the one thread" \
	"get_reactions $A1,get_reactions $A3,read_thread $A1" \
	"$(jq -r 'select(.input.message_ts) | "\(.tool | sub("^.*slack_"; "")) \(.input.message_ts)"' "$FIX/reads.jsonl" | tr '\n' ',' | sed 's/,$//')"
assert_eq "and tries the failed channel once more" "2" "$(jq -r 'select(.input.channel_id == "'"$CH2"'") | .tool' "$FIX/reads.jsonl" | wc -l | tr -d ' ')"
assert_eq "the alerts in the week, those not done first, each newest first, no subscription id in a title" \
	"api-latency-prod fired (api-prod)|svc-health-incident-prod fired|Importer error in prod|queue-depth-prod fired (queue-prod)" "$(newest '[.[].title] | join("|")')"
assert_eq "status is the furthest reaction, unmarked with none" "in progress|unmarked|unmarked|done" "$(newest '[.[].status] | join("|")')"
assert_eq "who claimed it is who added that reaction" "Dev Two|null|null|Dev One +1" "$(newest '[.[].claimedBy | tostring] | join("|")')"
assert_eq "the impact is the ops bot's headline, links as their text" \
	"the database was failing over; requests queued for four minutes|null|null|null" "$(newest '[.[].impact | tostring] | join("|")')"
assert_eq "each links to its post" "https://team.example.test/archives/$CH/p${A1/./}" "$(newest '.[0].url')"
assert_eq "the count is of what is not done, called unmarked, from the oldest of them" \
	"3 unmarked $(jq -nr --argjson t "$((NOW - 7200))" '$t | todate')" "$(jq -r '.health.alerts | "\(.open) \(.openLabel) \(.oldestOpenAt)"' "$DIR/alerts.json")"
assert_eq "advisories, by rule name or by sev4, are counted apart and never listed" "2" "$(jq '.health.alerts.advisories' "$DIR/alerts.json")"
assert_eq "health claims no service state from reactions" "null" "$(jq -r '.health.status' "$DIR/alerts.json")"
assert_eq "no usage" "false" "$(jq 'has("usage")' "$DIR/alerts.json")"
assert_eq "the summary says how far back, and that a read failed" \
	"4 in the last 7 days · 1 channel read(s) failed, shown as last read" "$(jq -r '.health.summary' "$DIR/alerts.json")"
assert_eq "the log counts the unmarked and the advisories" "3 2" "$(jq -r '"\(.unmarked) \(.advisories)"' <<< "$out")"
assert_eq "the log counts what else the channels held, by kind, and no text" \
	'{"broadcast":1,"other":1,"service health":1,"slackbot copy":1}' "$(jq -c '.skipped' <<< "$out")"
assert_eq "and the cost" "0.02" "$(jq -c '.cost' <<< "$out")"
assert_eq "every call allows the three read tools, and only them" \
	"mcp__claude_ai_Slack__slack_read_channel,mcp__claude_ai_Slack__slack_read_thread,mcp__claude_ai_Slack__slack_get_reactions" "$(sort -u "$FIX/allowed.txt")"
assert_eq "and admits the Slack connector only" "https://mcp.slack.com/*" "$(sort -u "$FIX/servers.txt")"
assert_eq "on the cheap model" "2" "$(grep -c -- '--model haiku' "$FIX/argv.txt")"

echo
echo "=== again, nothing moved: the channels only ==="
printf 'Channel: #more-alerts (%s)\n\n' "$CH2" > "$FIX/channel-$CH2.txt"
out="$(run)"
rc=$?
assert_eq "a run whose reads all came back is ok" "0" "$rc"
assert_eq "one call, the channels" "1" "$(jq '.calls' <<< "$out")"
assert_eq "who claimed and the impact are kept from the last run" "Dev Two|the database was failing over; requests queued for four minutes" \
	"$(newest '.[0] | "\(.claimedBy)|\(.impact)"')"

echo
echo "=== a reaction moves: that alert's reactions are read again ==="
write_channel "eyes (1), hammer_and_wrench (1), check (1)"
printf 'Reactions on message:\n\n:eyes: × 1 — Dev One (UDEVONE01)\n:hammer_and_wrench: × 1 — Dev Two (UDEVTWO02)\n:white_check_mark: × 1 — Dev Two (UDEVTWO02)' > "$FIX/reactions-$CH-$A1.txt"
out="$(FAKE_EXTRA='mcp__claude_ai_Slack__slack_read_channel {"channel_id":"CELSEWHERE","limit":100,"response_format":"detailed"}' run)"
assert_eq "only that one" "get_reactions $A1" \
	"$(jq -r 'select(.input.message_ts) | "\(.tool | sub("^.*slack_"; "")) \(.input.message_ts)"' "$FIX/reads.jsonl")"
assert_eq "it is done now, by who checked it" "done Dev Two" "$(jq -r --arg ts "$A1" '.health.alerts.newest[] | select(.url | endswith($ts | sub("\\."; ""))) | "\(.status) \(.claimedBy)"' "$DIR/alerts.json")"
assert_eq "one fewer unmarked" "2" "$(jq -r '.health.alerts.open' "$DIR/alerts.json")"
assert_eq "a read nobody asked for is refused by the hook" "CELSEWHERE" "$(jq -r '.channel_id' "$FIX/denied.jsonl" | sort -u)"

echo
echo "=== the channel read fails: its alerts stay as last read ==="
mv "$FIX/channel-$CH.txt" "$FIX/gone.txt"
out="$(run)"
assert_eq "the run fails" "1" "$(jq '.failed.channels' <<< "$out")"
assert_eq "the alerts and advisories are those of the last run" "4 2" "$(jq -r '.health.alerts | "\(.newest | length) \(.advisories)"' "$DIR/alerts.json")"
assert_eq "the count is said to be short of a channel" "true" "$(jq -r '.health.alerts.incomplete' "$DIR/alerts.json")"

echo
echo "=== no channels set ==="
echo '{}' > "$DIR/settings.json"
out="$("$ALERTS" --dir "$DIR" 2> /dev/null)"
assert_eq "it cannot run, and says why" "2 alerts.channels in settings.json is not a list of channel ids" "$? $(jq -r .error <<< "$out")"

echo
echo "=== summary: $pass passed, $fail failed ==="
[ "$fail" -eq 0 ]
