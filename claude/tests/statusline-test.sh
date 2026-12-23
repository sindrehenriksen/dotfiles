#!/usr/bin/env bash
# Exercises claude/statusline.sh's strong-tier share segment against a fake
# claude-usage-tally, and its login countdown against a fake `claude auth
# status`, with a throwaway state directory.
set -u

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LINE="$HERE/../statusline.sh"

pass=0
fail=0
ok()  { pass=$((pass + 1)); printf 'ok   - %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf 'FAIL - %s\n' "$1"; }
check() { if eval "$2"; then ok "$1"; else bad "$1"; fi; }

if ! command -v jq >/dev/null; then
    echo "FAIL - jq is not on PATH"
    exit 1
fi

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

unset CLAUDE_CONFIG_DIR
export XDG_STATE_HOME="$TMP/state"
export XDG_CONFIG_HOME="$TMP/config"
STATE="$XDG_STATE_HOME/claude"
CACHE="$STATE/strong-share"

# A tally that counts its runs, stays running until $TMP/hold is removed (a
# case that renders again while a refresh is in flight must not depend on how
# fast its renders are), and prints $FAKE_SHARE.
cat >"$TMP/tally" <<EOF
#!/usr/bin/env bash
echo "run \$*" >>"$TMP/runs"
for _ in \$(seq 1 200); do [ -e "$TMP/hold" ] || break; sleep 0.05; done
[ "\${1:-}" = --strong-share ] && printf '%s\n' "\${FAKE_SHARE:-}"
EOF
chmod +x "$TMP/tally"
export CLAUDE_USAGE_TALLY="$TMP/tally"
export FAKE_SHARE=42

# A login that ends $FAKE_LOGIN_LEFT seconds from now (30 days unless set),
# one that fails with FAKE_LOGIN_FAIL, or hangs with FAKE_LOGIN_HANG.
cat >"$TMP/claude" <<EOF
#!/usr/bin/env bash
echo "\$CLAUDE_CONFIG_DIR \$*" >>"$TMP/logins"
[ -n "\${FAKE_LOGIN_FAIL:-}" ] && exit 1
[ -n "\${FAKE_LOGIN_HANG:-}" ] && sleep 3
end=\$((\$(date +%s) + \${FAKE_LOGIN_LEFT:-2592000}))
if [ "\$(uname)" = Linux ]; then iso=\$(date -u -d "@\$end" +%Y-%m-%dT%H:%M:%S.000Z); else iso=\$(date -u -r "\$end" +%Y-%m-%dT%H:%M:%S.000Z); fi
printf '{"loggedIn":true,"authMethod":"claude.ai","loginExpiresAt":"%s"}\n' "\$iso"
EOF
chmod +x "$TMP/claude"
export LOGIN_EXPIRY_CLAUDE_BIN="$TMP/claude"

# A claude that answers model-usage.sh's usage request with the captured answer
# (fixtures/model-usage) when FAKE_USAGE is set: "ok" as captured, "unscoped" with
# no per-model windows, "reshaped" with windows of a shape the reader does not know.
# Unset, it fails, so a render that starts a read finds none. FAKE_USAGE_HANG makes
# it hang, ignoring TERM, with a child of its own; their pids go to usage-pids.
FIXTURE="$HERE/fixtures/model-usage/get-usage-response.jsonl"
cat >"$TMP/usage-claude" <<EOF
#!/usr/bin/env bash
printf '%s|%s\n' "\${CLAUDE_CONFIG_DIR:-}" "\$*" >>"$TMP/usage-reads"
req=\$(cat)
printf '%s\n' "\$req" >"$TMP/usage-request"
if [ -n "\${FAKE_USAGE_HANG:-}" ]; then
    trap '' TERM
    sleep 30 &
    echo "\$\$ \$!" >"$TMP/usage-pids"
    wait
fi
[ -n "\${FAKE_USAGE:-}" ] || exit 1
printf '{"type":"system","subtype":"init"}\n'
jq -c --arg id "\$(jq -r .request_id <<<"\$req")" --arg mode "\$FAKE_USAGE" '.response.request_id = \$id
    | if \$mode == "unscoped" then del(.response.response.rate_limits.model_scoped)
      elif \$mode == "reshaped" then .response.response.rate_limits.model_scoped |= map({name: .display_name, percent: .utilization})
      else . end' "$FIXTURE"
EOF
chmod +x "$TMP/usage-claude"
export MODEL_USAGE_CLAUDE_BIN="$TMP/usage-claude"

# The models' own limits are off by default; the cases for them run with them on.
mkdir -p "$XDG_CONFIG_HOME"
: >"$XDG_CONFIG_HOME/claude-model-limits"

INPUT='{"cwd":"/","context_window":{"total_input_tokens":1,"total_output_tokens":1},"rate_limits":{"five_hour":{"used_percentage":99},"seven_day":{"used_percentage":18}},"model":{"display_name":"Claude Fable 5.2"}}'
render() { bash "$LINE" <<<"$INPUT"; }
runs() { [ -f "$TMP/runs" ] && wc -l <"$TMP/runs" | tr -d ' ' || echo 0; }
settle() {
    local i l busy
    rm -f "$TMP/hold"
    for i in $(seq 1 50); do
        busy=""
        for l in "$STATE/strong-share.lock" "$STATE"/model-usage-*.lock; do [ -d "$l" ] && busy=1; done
        [ -n "$busy" ] || return 0
        sleep 0.1
    done
}
reset() { rm -rf "$STATE" "$TMP/runs"; : >"$TMP/hold"; }

reset
out=$(render)
check "no cache: the line has no share segment" '[[ $out == "t:2 | 5h:1% w:82% | fable 5.2 | /" ]]'
settle
check "no cache: one refresh was started, and filled the cache" '[ "$(runs)" = 1 ] && [[ $(cat "$CACHE") == *" 42 0" ]]'
out=$(render)
check "after the refresh: the strong tier's share shows after the weekly figure" '[[ $out == "t:2 | 5h:1% w:82% fs:42% | fable 5.2 | /" ]]'
settle
check "a fresh cache starts no refresh" '[ "$(runs)" = 1 ]'

# The tier's own weekly limit is not in the status line's input, so the share is shown
# as the tally gave it: nothing left of that limit is worked out from it, nothing marked.
weekly() { bash "$LINE" <<<"${INPUT/\"used_percentage\":18/\"used_percentage\":$1}"; }
reset
mkdir -p "$STATE"
echo "$(date +%s) 95 0" >"$CACHE"
out=$(weekly 52)
check "weekly 52% at a 95% share: the share, unmarked, not a remaining figure" '[[ $out == *" w:48% fs:95% | "* ]]'
out=$(bash "$LINE" <<<'{"cwd":"/"}')
check "no weekly figure: no segment" '[[ $out != *"fs:"* ]]'

reset
mkdir -p "$STATE"
echo "1000 33" >"$CACHE"
out=$(render)
out2=$(render)
out3=$(render)
check "stale cache: the old value is still shown" '[[ $out == *" fs:33% | "* && $out3 == *" fs:33% | "* ]]'
settle
check "stale cache: renders in a row start one refresh" '[ "$(runs)" = 1 ]'
check "stale cache: the refresh replaced the value" '[[ $(cat "$CACHE") == *" 42 0" ]]'

reset
mkdir -p "$STATE"
echo "1000 33" >"$CACHE"
FAKE_SHARE= render >/dev/null
settle
check "failed refresh: keeps the old value with a new time, so it retries hourly" '[ "$(cut -d" " -f2 "$CACHE")" = 33 ] && [ "$(cut -d" " -f1 "$CACHE")" -gt 1000 ]'

# Pace marks and time left, with a fixed "now" (STATUSLINE_NOW) and UTC as local time.
epoch() { if [ "$(uname)" = Linux ]; then date -u -d "$1" +%s; else date -u -j -f '%Y-%m-%d %H:%M:%S' "$1" +%s; fi; }
paced() { # now five-hour-used five-hour-reset week-used week-reset
    local json="{\"cwd\":\"/\",\"rate_limits\":{\"five_hour\":{\"used_percentage\":$2,\"resets_at\":$3},\"seven_day\":{\"used_percentage\":$4,\"resets_at\":$5}}}"
    TZ=UTC STATUSLINE_NOW=$1 bash "$LINE" <<<"$json"
}
reset
NOW=$(epoch "2026-12-02 12:00:00")
out=$(paced "$NOW" 44 $((NOW + 10800)) 0 $((NOW + 86400)))
check "5h: 2 of 5 hours gone, 44% used: not marked, labelled by hours left" '[[ $out == *" 3h:56% "* ]]'
out=$(paced "$NOW" 45 $((NOW + 10800)) 0 $((NOW + 86400)))
check "5h: 45% used against 40% of the time: marked" '[[ $out == *" !3h:55% "* ]]'
out=$(paced "$NOW" 10 $((NOW + 2400)) 0 $((NOW + 86400)))
check "5h: under an hour left labels it in minutes" '[[ $out == *" 40m:90% "* ]]'
out=$(paced "$NOW" 10 $((NOW - 60)) 0 $((NOW + 86400)))
check "5h: a reset time already past keeps the 5h label and no mark" '[[ $out == *" 5h:90% "* ]]'
out=$(bash "$LINE" <<<"$INPUT")
check "no reset time: neither time left nor mark" '[[ $out == "t:2 | 5h:1% w:82% | "* ]]'

# Week window Mon 2026-11-30 00:00 to Mon 2026-12-07 00:00 UTC; 40 working hours (Mon-Fri 09-17),
# which is what a work seat counts.
WRESET=$(epoch "2026-12-07 00:00:00")
FIVE=$((WRESET + 99999))
wk() { CLAUDE_CONFIG_DIR="$HOME/.claude-work" paced "$(epoch "$1")" 0 $FIVE "$2" $WRESET; }
out=$(wk "2026-11-30 13:00:00" 11)
check "week: Monday 13:00 is 4 of 40 working hours: 11% used is not marked, labelled by the days left" '[[ $out == *" 6d:89% "* ]]'
out=$(wk "2026-11-30 13:00:00" 12)
check "week: Monday 13:00, 12% used is marked" '[[ $out == *" !6d:88% "* ]]'
out=$(wk "2026-11-30 08:00:00" 1)
check "week: Monday before 09:00 counts no working time, any use is marked" '[[ $out == *" !6d:99% "* ]]'
out=$(wk "2026-12-04 13:00:00" 99)
check "week: Friday 13:00 is 36 of 40 hours: 99% is not marked" '[[ $out == *" 2d:1% "* ]]'
out=$(wk "2026-12-04 13:00:00" 100)
check "week: Friday 13:00, 100% used is marked" '[[ $out == *" !2d:0% "* ]]'
out=$(wk "2026-12-05 12:00:00" 90)
check "week: Saturday counts the whole working week as gone: 90% used is not marked" '[[ $out == *" 1d:10% "* ]]'
out=$(wk "2026-11-30 09:00:00" 0)
check "week: the label is in calendar days, whatever the basis" '[[ $out == *" 6d:100% "* ]]'
out=$(CLAUDE_CONFIG_DIR="$HOME/.claude-work" paced "$(epoch "2026-12-06 23:00:00")" 0 $FIVE 0 "$(epoch "2026-12-07 10:00:00")")
check "week: under a day left labels it in hours" '[[ $out == *" 11h:100% "* ]]'
# The private seat, and a session with no config dir (which is that seat), count calendar time.
priv() { CLAUDE_CONFIG_DIR="$HOME/.claude" paced "$(epoch "$1")" 0 $FIVE "$2" $WRESET; }
out=$(priv "2026-11-30 13:00:00" 8)
check "private week: Monday 13:00 is 13 of 168 hours: 8% used is not marked" '[[ $out == *" 6d:92% "* ]]'
out=$(priv "2026-11-30 13:00:00" 9)
check "private week: Monday 13:00, 9% used is marked" '[[ $out == *" !6d:91% "* ]]'
out=$(priv "2026-12-05 12:00:00" 90)
check "private week: Saturday noon is 132 of 168 hours: 90% used is marked" '[[ $out == *" !1d:10% "* ]]'
out=$(paced "$(epoch "2026-12-05 12:00:00")" 0 $FIVE 90 $WRESET)
check "no config dir counts as the private seat" '[[ $out == *" !1d:10% "* ]]'
mkdir -p "$XDG_CONFIG_HOME"
printf '# seat basis\n.claude hours 12345 9-17\n.claude-work calendar\n' >"$XDG_CONFIG_HOME/claude-week-basis"
out=$(priv "2026-11-30 13:00:00" 11)
check "a configured basis wins: the private seat on working hours" '[[ $out == *" 6d:89% "* ]]'
out=$(wk "2026-12-05 12:00:00" 90)
check "a configured basis wins: a work seat on calendar time" '[[ $out == *" !1d:10% "* ]]'
printf '.claude-work hours 0 25-9\n' >"$XDG_CONFIG_HOME/claude-week-basis"
out=$(wk "2026-11-30 13:00:00" 11)
check "a malformed line is ignored: the seat keeps its default" '[[ $out == *" 6d:89% "* ]]'
printf '.claude hours 12345 9-17' >"$XDG_CONFIG_HOME/claude-week-basis"
out=$(priv "2026-11-30 13:00:00" 11)
check "a last line without a newline still counts" '[[ $out == *" 6d:89% "* ]]'
printf '.claude hours 12345 9-17\r\n.claude-work calendar\r\n' >"$XDG_CONFIG_HOME/claude-week-basis"
out=$(priv "2026-11-30 13:00:00" 11)
out2=$(wk "2026-12-05 12:00:00" 90)
check "lines ending in CRLF count" '[[ $out == *" 6d:89% "* && $out2 == *" !1d:10% "* ]]'
rm -f "$XDG_CONFIG_HOME/claude-week-basis"
settle

# A week across a daylight-saving change counts each local day once: halfway through
# it, half has gone with every hour of every day counted, and a work seat's default
# still has 40 hours in the week.
# shellcheck source=../usage-pace.sh
. "$HERE/../usage-pace.sh"
oslo() { TZ=Europe/Oslo usage_elapsed_percent "$1" 604800 "$2" "${@:3}"; }
FALL=1792580400   # Wednesday 2026-10-21 13:00 Oslo; clocks go back on the 25th
SPRING=1774436400 # Wednesday 2026-03-25 12:00 Oslo; clocks go forward on the 29th
check "all hours counted, clocks going back: half the week at its middle" \
    '[ "$(oslo $((FALL + 604800)) $((FALL + 302400)) hours 0123456 0 24)" = 50 ]'
check "all hours counted, clocks going forward: half the week at its middle" \
    '[ "$(oslo $((SPRING + 604800)) $((SPRING + 302400)) hours 0123456 0 24)" = 50 ]'
# Thursday 00:00 to Thursday 00:00 local, with Monday 13:00 20 of the 40 working hours in.
check "working hours, clocks going back: 20 of 40 by Monday 13:00" \
    '[ "$(oslo $((1792620000 + 604800)) 1793016000 hours 12345 9 17)" = 50 ]'
check "working hours, clocks going forward: 20 of 40 by Monday 13:00" \
    '[ "$(oslo $((1774479600 + 604800)) 1774868400 hours 12345 9 17)" = 50 ]'
check "the reset label is in local time, across a daylight-saving change too" \
    '[ "$(TZ=Europe/Oslo usage_reset_label $((1792620000 + 604800)) 1793016000)" = "Wed 23h" ] && [ "$(TZ=UTC usage_reset_label $((1792620000 + 604800)) 1793016000)" = "Wed 22h" ]'
check "no reset label once the reset has passed" \
    '[ -z "$(usage_reset_label 1000000000 1000000000)" ]'

# The weekly window began at its reset time minus seven days.
RESET=1900000000
START=$((RESET - 604800))
withreset() { bash "$LINE" <<<"${INPUT/\"used_percentage\":18/\"used_percentage\":${1:-18},\"resets_at\":$RESET}"; }
reset
out=$(withreset)
settle
check "a known reset: the tally counts from the window start, and the cache says so" \
    '[ "$(runs)" = 1 ] && [[ $(cat "$TMP/runs") == "run --strong-share --since $START" ]] && [[ $(cat "$CACHE") == *" 42 $START" ]]'
out=$(withreset 52)
check "that share is shown with the weekly figure of the same window" '[[ $out == *" fs:42% | "* ]]'
settle
check "same window, fresh cache: no refresh" '[ "$(runs)" = 1 ]'

reset
mkdir -p "$STATE"
echo "$(date +%s) 95 $((START - 604800))" >"$CACHE"
out=$(withreset 52)
check "a share from last week's window is not shown" '[[ $out != *"fs:"* ]]'
settle
check "the reset starts a refresh at once, though the cache is fresh" '[ "$(runs)" = 1 ] && [[ $(cat "$CACHE") == *" 42 $START" ]]'

reset
mkdir -p "$STATE"
echo "$(date +%s) 95 $((START - 604800))" >"$CACHE"
FAKE_SHARE= withreset >/dev/null
settle
check "a failed refresh after a reset holds no share, and is not retried every render" \
    '[[ $(cut -d" " -f2- "$CACHE") == "- $START" ]] && out=$(withreset 52) && [[ $out != *"fs:"* ]] && settle && [ "$(runs)" = 1 ]'

reset
mkdir -p "$STATE"
echo "$(date +%s) 64 0" >"$CACHE"
out=$(withreset 44)
check "reset time unknown before, known now: the trailing-week share is not reused" '[[ $out != *"fs:"* ]]'
settle

reset
out=$(render)
settle
check "no reset time: the trailing seven days, no --since" '[[ $(cat "$TMP/runs") == "run --strong-share" ]]'

reset
mkdir -p "$STATE/strong-share.lock"
render >/dev/null
sleep 0.2
check "a refresh already running: none is started" '[ "$(runs)" = 0 ]'

reset
out=$(CLAUDE_CONFIG_DIR="$HOME/.claude-work-2" render)
check "seat 2 leads the line, set off from the token count" '[[ $out == "w2 | t:"* ]]'
out=$(CLAUDE_CONFIG_DIR="$HOME/.claude-work" render)
check "seat 1 is named" '[[ $out == "w1 | t:"* ]]'
mkdir -p "$TMP/queue/s1"
echo '{}' >"$TMP/queue/s1/1.json"
QUEUED_INPUT=${INPUT/\{/\{\"session_id\":\"s1\",}
out=$(DESK_QUEUE_DIR="$TMP/queue" CLAUDE_CONFIG_DIR="$HOME/.claude-work" bash "$LINE" <<<"$QUEUED_INPUT")
check "a waiting message is counted before the seat" '[[ $out == "q:1 w1 | t:"* ]]'
out=$(DESK_QUEUE_DIR="$TMP/queue" CLAUDE_CONFIG_DIR="$HOME/.claude" bash "$LINE" <<<"$QUEUED_INPUT")
check "and leads alone off a work seat" '[[ $out == "q:1 | t:"* ]]'
out=$(CLAUDE_CONFIG_DIR="$HOME/.claude" render)
check "the personal dir is not named" '[[ $out == "t:"* ]]'

reset
mkdir -p "$STATE"
echo "1000 33" >"$CACHE"
out=$(CLAUDE_CONFIG_DIR="$HOME/.claude-work-2" render)
rm -f "$TMP/hold"
for _ in $(seq 1 50); do [ -d "$STATE/strong-share-.claude-work-2.lock" ] || break; sleep 0.1; done
check "a seat has its own cache, not the shared one" '[[ $out != *" fs:33%"* && $(cat "$CACHE") == "1000 33" && -f "$STATE/strong-share-.claude-work-2" ]]'

reset
rm -f "$TMP/hold"
USAGE="$STATE/usage-.claude-work-2.json"
WINDOWS='{"cwd":"/","rate_limits":{"five_hour":{"used_percentage":12.5,"resets_at":1900000000},"seven_day":{"used_percentage":40},"other_weekly":{"used_percentage":7,"resets_at":1900500000}}}'
CLAUDE_CONFIG_DIR="$HOME/.claude-work-2" bash "$LINE" <<<"$WINDOWS" >/dev/null
check "every window is saved per seat, its reset time only when sent" \
    '[[ $(jq -c ".windows" "$USAGE") == "{\"five_hour\":{\"used_percentage\":12.5,\"resets_at\":1900000000},\"seven_day\":{\"used_percentage\":40},\"other_weekly\":{\"used_percentage\":7,\"resets_at\":1900500000}}" ]] && jq -e ".seen_at > 0" "$USAGE" >/dev/null'
CLAUDE_CONFIG_DIR="$HOME/.claude-work-2" bash "$LINE" <<<'{"cwd":"/"}' >/dev/null
check "a payload without limits leaves the saved windows alone" 'jq -e ".windows.five_hour" "$USAGE" >/dev/null'
reset
render >/dev/null
check "no config dir: nothing is saved" '[ -z "$(ls "$STATE" | grep "^usage")" ]'

# model-usage.sh: each model's own weekly window, read from Claude Code's usage
# request and kept per seat, with the clock fixed by MODEL_USAGE_NOW. The fixture's
# window resets at R; T0 is a day before.
MU="$HERE/../model-usage.sh"
R=1796421599
T0=$((R - 86400))
MUFILE="$STATE/model-usage-seat-a.json"
mu() { MODEL_USAGE_NOW=${MU_NOW:-$T0} bash "$MU" "$@"; }
reads() { [ -f "$TMP/usage-reads" ] && wc -l <"$TMP/usage-reads" | tr -d ' ' || echo 0; }
settle
reset
rm -f "$TMP/usage-reads"
out=$(FAKE_USAGE=ok mu --now "$TMP/seat-a")
check "a read keeps each model's window by its name: used percent and reset" \
    '[ "$(jq -c ".windows" "$MUFILE")" = "{\"Fable\":{\"used_percentage\":72,\"resets_at\":$R}}" ] && [ "$(jq -c "[.seen_at, .checked_at]" "$MUFILE")" = "[$T0,$T0]" ]'
check "and nothing else of the answer" '[ "$(jq -c keys "$MUFILE")" = "[\"checked_at\",\"seen_at\",\"windows\"]" ]'
check "and prints what it kept" '[ "$(jq -c .windows <<<"$out")" = "$(jq -c .windows "$MUFILE")" ]'
check "the request is for the usage figures alone, without the transcript scan" \
    '[ "$(jq -c ".request | [.subtype, .skip_behaviors]" "$TMP/usage-request")" = "[\"get_usage\",true]" ]'
line=$(cat "$TMP/usage-reads")
check "under the seat's config dir, with no tools, settings, MCP servers or session, and a spend ceiling" \
    '[[ $line == "$TMP/seat-a|-p "* && $line == *" --restricted "* && $line == *" --tools  --strict-mcp-config "* && $line == *" --no-session-persistence "* && $line == *" --permission-mode dontAsk "* && $line == *" --max-budget-usd "* ]]'

MU_NOW=$((T0 + 60)) mu --now "$TMP/seat-a" >/dev/null
check "a failed read keeps the last figures and when they were read, and says it failed" \
    '[ "$(jq -c "[.seen_at, .checked_at, .windows.Fable.used_percentage, (.error | length > 0)]" "$MUFILE")" = "[$T0,$((T0 + 60)),72,true]" ]'
MU_NOW=$((T0 + 120)) FAKE_USAGE=reshaped mu --now "$TMP/seat-a" >/dev/null
check "per-model windows of a shape it cannot read are a failed read, not a reading of none" \
    '[ "$(jq -c "[.seen_at, .checked_at, .windows.Fable.used_percentage, (.error | length > 0)]" "$MUFILE")" = "[$T0,$((T0 + 120)),72,true]" ]'
rm -f "$MUFILE"
FAKE_USAGE=unscoped mu --now "$TMP/seat-a" >/dev/null
check "an answer without per-model windows is no reading: no figures, an error" \
    'jq -e "(has(\"windows\") | not) and .seen_at == null and (.error | length > 0)" "$MUFILE" >/dev/null'

rm -f "$MUFILE" "$TMP/usage-reads"
FAKE_USAGE=ok mu "$TMP/seat-a" >/dev/null
MU_NOW=$((T0 + 600)) FAKE_USAGE=ok mu "$TMP/seat-a" >/dev/null
check "a reading under fifteen minutes old answers without a read" '[ "$(reads)" = 1 ]'
out=$(MU_NOW=$((T0 + 1000)) FAKE_USAGE=ok mu --no-wait "$TMP/seat-a")
settle
check "--no-wait prints the older reading and reads again behind it" \
    '[ "$(jq -r .seen_at <<<"$out")" = $T0 ] && [ "$(reads)" = 2 ] && [ "$(jq -r .seen_at "$MUFILE")" = $((T0 + 1000)) ]'
mkdir -p "$MUFILE.lock"
MU_NOW=$((T0 + 5000)) FAKE_USAGE=ok mu --no-wait "$TMP/seat-a" >/dev/null
sleep 0.2
check "a read already running: none is started" '[ "$(reads)" = 2 ]'
rmdir "$MUFILE.lock"

rm -f "$TMP/usage-pids"
start=$(date +%s)
MODEL_USAGE_TIMEOUT_SECS=1 MODEL_USAGE_KILL_GRACE_SECS=1 FAKE_USAGE_HANG=1 FAKE_USAGE=ok MU_NOW=$((T0 + 9000)) mu --now "$TMP/seat-a" >/dev/null
check "a read that hangs is given up, and says so" \
    '[ $(($(date +%s) - start)) -lt 5 ] && [ "$(jq -r .seen_at "$MUFILE")" = $((T0 + 1000)) ] && jq -e ".error | test(\"answer\")" "$MUFILE" >/dev/null'
read -r hung_pid hung_child <"$TMP/usage-pids"
check "one that ignores TERM is killed after the grace, its own child with it" \
    '! kill -0 "$hung_pid" 2>/dev/null && ! kill -0 "$hung_child" 2>/dev/null'

rm -f "$TMP/usage-reads"
(unset CLAUDE_CONFIG_DIR; FAKE_USAGE=ok mu --now >/dev/null)
check "no config dir: Claude Code's own default, kept as the .claude seat" \
    '[[ $(cat "$TMP/usage-reads") == "|-p "* ]] && [ -f "$STATE/model-usage-.claude.json" ]'

# Every fresh successful read also appends one line to a history beside the reading.
HIST="$STATE/model-usage-seat-a.history.jsonl"
rm -f "$MUFILE" "$HIST"
FAKE_USAGE=ok mu --now "$TMP/seat-a" >/dev/null
check "a fresh read appends one history line: when, each model's window, the all-models week" \
    '[ "$(wc -l <"$HIST" | tr -d " ")" = 1 ] && [ "$(jq -c . "$HIST")" = "{\"at\":$T0,\"windows\":{\"Fable\":{\"used_percentage\":72,\"resets_at\":$R}},\"seven_day\":{\"used_percentage\":13,\"resets_at\":$R}}" ]'
MU_NOW=$((T0 + 600)) FAKE_USAGE=ok mu "$TMP/seat-a" >/dev/null
check "a cached answer appends nothing" '[ "$(wc -l <"$HIST" | tr -d " ")" = 1 ]'
MU_NOW=$((T0 + 1200)) mu --now "$TMP/seat-a" >/dev/null
MU_NOW=$((T0 + 1300)) FAKE_USAGE=unscoped mu --now "$TMP/seat-a" >/dev/null
check "a failed read appends nothing" '[ "$(wc -l <"$HIST" | tr -d " ")" = 1 ]'
for i in $(seq 1 5000); do echo "{\"at\":$i}"; done >"$HIST"
MU_NOW=$((T0 + 1800)) FAKE_USAGE=ok mu --now "$TMP/seat-a" >/dev/null
check "past 5,000 lines the oldest half goes, and the new reading stays" \
    '[ "$(wc -l <"$HIST" | tr -d " ")" = 2500 ] && [ "$(head -n 1 "$HIST" | jq -r .at)" = 2502 ] && [ "$(tail -n 1 "$HIST" | jq -r .at)" = $((T0 + 1800)) ]'

# On the status line, as what is left of each model's window beside w:, its initial
# for a label, in place of the fs: share; marked by the same pace rule, with the
# reading's age past an hour, gone past six hours or once its reset has passed.
MUC="$STATE/model-usage-.claude.json"
mline() { # now seen-at used
    mkdir -p "$STATE"
    printf '{"checked_at":%d,"seen_at":%d,"windows":{"Fable":{"used_percentage":%s,"resets_at":%d}}}\n' "$1" "$2" "$3" "$R" >"$MUC"
    echo "$1 42 $((R - 604800))" >"$STATE/strong-share-.claude"
    TZ=UTC STATUSLINE_NOW=$1 MODEL_USAGE_NOW=$1 CLAUDE_CONFIG_DIR="$HOME/.claude" \
        bash "$LINE" <<<"{\"cwd\":\"/\",\"rate_limits\":{\"seven_day\":{\"used_percentage\":65,\"resets_at\":$R}}}"
}
reset
out=$(mline $T0 $((T0 - 600)) 72)
check "a recent reading: what is left of the model's week, in place of the share" '[[ $out == *" 1d:35% f:28% | "* ]]'
out=$(mline $((R - 4 * 86400)) $((R - 4 * 86400)) 72)
check "ahead of pace: 72% used with three of seven days gone is marked" '[[ $out == *" !f:28% | "* ]]'
out=$(mline $T0 $((T0 - 7200)) 72)
check "a reading two hours old says so" '[[ $out == *" f:28%·2h | "* ]]'
out=$(mline $T0 $((T0 - 7 * 3600)) 72)
check "a reading over six hours old is not shown: the share stands in" '[[ $out == *" 1d:35% fs:42% | "* && $out != *" f:"* ]]'
out=$(mline $((R + 60)) $((R - 60)) 72)
check "once its reset has passed, not shown" '[[ $out != *" f:"* ]]'
settle

reset
rm -f "$TMP/usage-reads"
seatb() { TZ=UTC STATUSLINE_NOW=$T0 MODEL_USAGE_NOW=$T0 FAKE_USAGE=ok CLAUDE_CONFIG_DIR="$TMP/seat-b" bash "$LINE" <<<"$INPUT"; }
out=$(seatb)
settle
out=$(seatb)
check "with no reading for its seat, a render starts one read, and a later render shows it" \
    '[ "$(reads)" = 1 ] && [[ $(cat "$TMP/usage-reads") == "$TMP/seat-b|"* && $out == *" f:28% | "* ]]'
settle

# Off, as by default: neither figure shows, and neither read is started.
rm "$XDG_CONFIG_HOME/claude-model-limits"
reset
rm -f "$TMP/usage-reads"
out=$(seatb)
settle
check "off: a render starts no usage read and no tally" '[ "$(reads)" = 0 ] && [ "$(runs)" = 0 ]'
out=$(mline $T0 $((T0 - 600)) 72)
check "off: a recent reading and a cached share show nothing" '[[ $out == *" 1d:35% | "* && $out != *" f:"* && $out != *"fs:"* ]]'
: >"$XDG_CONFIG_HOME/claude-model-limits"

# The login countdown. The lookup runs behind a render, so a case renders once to
# start it, waits for it, and renders again. Each case has a config dir of its own,
# so a lookup an earlier render left running cannot answer for it.
RED=$'\e[31m'
DIM=$'\e[2m'
PLAIN=$'\e[0m'
login_n=0
login_reset() {
    settle
    login_n=$((login_n + 1))
    export CLAUDE_CONFIG_DIR="$TMP/login-$login_n"
    LOGIN_CACHE="$STATE/login-expiry-login-$login_n"
}
logins() { grep -c "^$CLAUDE_CONFIG_DIR " "$TMP/logins" 2>/dev/null || echo 0; }
login_settle() { local i; for i in $(seq 1 50); do [ -d "$LOGIN_CACHE.lock" ] || return 0; sleep 0.1; done; }
login_at() { # seconds left: $out is the line once the lookup has answered
    login_reset
    FAKE_LOGIN_LEFT=$1 render >/dev/null
    login_settle
    out=$(render)
}
login_at $((8 * 86400))
check "login: 8 days left shows nothing" '[[ $out == "t:2 | 5h:1% w:82%"* ]]'
login_at $((7 * 86400 - 60))
check "login: within 7 days the days left lead the limits, uncolored" '[[ $out == "t:2 | login 6d 5h:1% w:82%"* ]]'
login_at $((2 * 86400 - 60))
check "login: under 2 days it turns red" '[[ $out == *"| ${RED}login 1d${PLAIN} 5h:1%"* ]]'
login_at $((5 * 3600 + 60))
check "login: on the last day, hours" '[[ $out == *"| ${RED}login 5h${PLAIN} 5h:1%"* ]]'
login_at -60
check "login: once past, says so" '[[ $out == *"| ${RED}login expired${PLAIN} 5h:1%"* ]]'
render >/dev/null
render >/dev/null
login_settle
check "login: a fresh cache is used, with no lookup of its own" '[ "$(logins)" = 1 ]'

login_reset
FAKE_LOGIN_FAIL=1 render >/dev/null
login_settle
out=$(render)
check "login: a lookup that could not read the date shows a dim question mark, and is not retried every render" \
    '[[ $out == "t:2 | ${DIM}login ?${PLAIN} 5h:1% w:82%"* ]] && [ "$(logins)" = 1 ]'
login_reset
start=$(date +%s)
out=$(FAKE_LOGIN_HANG=1 render)
check "login: a lookup that hangs does not hold the render up" '[ $(($(date +%s) - start)) -lt 2 ]'
out=$(FAKE_LOGIN_HANG=1 render)
check "login: while a first lookup runs there is no segment, not even a question mark" \
    '[[ $out == "t:2 | 5h:1% w:82%"* ]]'
login_settle
unset CLAUDE_CONFIG_DIR

printf '\n%d passed, %d failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
