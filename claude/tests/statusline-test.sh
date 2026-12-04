#!/usr/bin/env bash
# Exercises claude/statusline.sh's strong-tier allowance segment against a fake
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

INPUT='{"cwd":"/","context_window":{"total_input_tokens":1,"total_output_tokens":1},"rate_limits":{"five_hour":{"used_percentage":99},"seven_day":{"used_percentage":18}},"model":{"display_name":"Claude Fable 5.2"}}'
render() { bash "$LINE" <<<"$INPUT"; }
runs() { [ -f "$TMP/runs" ] && wc -l <"$TMP/runs" | tr -d ' ' || echo 0; }
settle() { local i; rm -f "$TMP/hold"; for i in $(seq 1 50); do [ -d "$STATE/strong-share.lock" ] || return 0; sleep 0.1; done; }
reset() { rm -rf "$STATE" "$TMP/runs"; : >"$TMP/hold"; }

reset
out=$(render)
check "no cache: the line has no share segment" '[[ $out == "t:2 | 5h:1% w:82% | fable 5.2 | /" ]]'
settle
check "no cache: one refresh was started, and filled the cache" '[ "$(runs)" = 1 ] && [[ $(cat "$CACHE") == *" 42 0" ]]'
out=$(render)
check "after the refresh: the remaining allowance shows after the weekly figure" '[[ $out == "t:2 | 5h:1% w:82% f:85% | fable 5.2 | /" ]]'
settle
check "a fresh cache starts no refresh" '[ "$(runs)" = 1 ]'

# Remaining = 100 - (weekly used x share) / 50 x 100, clamped; marked when below 90% of the weekly remaining.
weekly() { bash "$LINE" <<<"${INPUT/\"used_percentage\":18/\"used_percentage\":$1}"; }
reset
mkdir -p "$STATE"
echo "$(date +%s) 95 0" >"$CACHE"
out=$(weekly 52)
check "weekly 52% at a 95% share: about nothing left, marked" '[[ $out == *" w:48% !f:1% | "* ]]'
echo "$(date +%s) 64 0" >"$CACHE"
out=$(weekly 44)
check "weekly 44% at a 64% share: 44% left against 56% weekly, marked" '[[ $out == *" w:56% !f:44% | "* ]]'
echo "$(date +%s) 100 0" >"$CACHE"
out=$(weekly 80)
check "more than the allowance used: clamped to 0" '[[ $out == *" !f:0% | "* ]]'
out=$(weekly 0)
check "nothing used: 100" '[[ $out == *" f:100% | "* ]]'
echo "$(date +%s) 50 0" >"$CACHE"
out=$(weekly 80)
check "equal to the weekly remaining, not marked" '[[ $out == *" w:20% f:20% | "* ]]'
out=$(weekly 78)
check "a bit under the weekly remaining, not marked" '[[ $out == *" w:22% f:22% | "* ]]'
echo "$(date +%s) 55 0" >"$CACHE"
out=$(weekly 50)
check "exactly 90% of the weekly remaining is not marked" '[[ $out == *" w:50% f:45% | "* ]]'
echo "$(date +%s) 56 0" >"$CACHE"
out=$(weekly 50)
check "below 90% of the weekly remaining is marked" '[[ $out == *" w:50% !f:44% | "* ]]'
out=$(bash "$LINE" <<<'{"cwd":"/"}')
check "no weekly figure: no segment" '[[ $out != *"f:"* ]]'

reset
mkdir -p "$STATE"
echo "1000 33" >"$CACHE"
out=$(render)
out2=$(render)
out3=$(render)
check "stale cache: the old value is still shown" '[[ $out == *" f:88% | "* && $out3 == *" f:88% | "* ]]'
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
check "week: Monday 13:00 is 4 of 40 working hours: 11% used is not marked" '[[ $out == *" 6d:89% "* ]]'
out=$(wk "2026-11-30 13:00:00" 12)
check "week: Monday 13:00, 12% used is marked" '[[ $out == *" !6d:88% "* ]]'
out=$(wk "2026-11-30 08:00:00" 1)
check "week: Monday before 09:00 counts no working time, any use is marked" '[[ $out == *" !6d:99% "* ]]'
out=$(wk "2026-12-04 13:00:00" 99)
check "week: Friday 13:00 is 36 of 40 hours: 99% is not marked, labelled in days" '[[ $out == *" 2d:1% "* ]]'
out=$(wk "2026-12-04 13:00:00" 100)
check "week: Friday 13:00, 100% used is marked" '[[ $out == *" !2d:0% "* ]]'
out=$(wk "2026-12-05 12:00:00" 90)
check "week: Saturday counts the whole working week as gone: 90% used is not marked, a day left" '[[ $out == *" 1d:10% "* ]]'
out=$(wk "2026-12-06 20:00:00" 90)
check "week: under a day left shows hours" '[[ $out == *" 4h:10% "* ]]'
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
check "that share is used for the weekly figure of the same window" '[[ $out == *" f:56% | "* ]]'
settle
check "same window, fresh cache: no refresh" '[ "$(runs)" = 1 ]'

reset
mkdir -p "$STATE"
echo "$(date +%s) 95 $((START - 604800))" >"$CACHE"
out=$(withreset 52)
check "a share from last week's window is not shown" '[[ $out != *"f:"* ]]'
settle
check "the reset starts a refresh at once, though the cache is fresh" '[ "$(runs)" = 1 ] && [[ $(cat "$CACHE") == *" 42 $START" ]]'

reset
mkdir -p "$STATE"
echo "$(date +%s) 95 $((START - 604800))" >"$CACHE"
FAKE_SHARE= withreset >/dev/null
settle
check "a failed refresh after a reset holds no share, and is not retried every render" \
    '[[ $(cut -d" " -f2- "$CACHE") == "- $START" ]] && out=$(withreset 52) && [[ $out != *"f:"* ]] && settle && [ "$(runs)" = 1 ]'

reset
mkdir -p "$STATE"
echo "$(date +%s) 64 0" >"$CACHE"
out=$(withreset 44)
check "reset time unknown before, known now: the trailing-week share is not reused" '[[ $out != *"f:"* ]]'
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
check "a seat has its own cache, not the shared one" '[[ $out != *" f:33%"* && $(cat "$CACHE") == "1000 33" && -f "$STATE/strong-share-.claude-work-2" ]]'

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
