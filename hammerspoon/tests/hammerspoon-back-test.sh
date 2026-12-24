#!/usr/bin/env bash
# macos/hammerspoon-back.sh starts Hammerspoon again after a crash and only
# then: a quit leaves no crash report. HOME is a temp dir, and pgrep, open
# and launchctl are stubs on PATH, so nothing reaches Hammerspoon or launchd.
set -u

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
JOB="$REPO/macos/hammerspoon-back.sh"
PLIST="$REPO/macos/com.local.HammerspoonBack.plist"

pass=0
fail=0
ok() { pass=$((pass + 1)); printf 'ok   - %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf 'FAIL - %s\n' "$1"; }
assert_eq() {
	if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (expected [$2], got [$3])"; fi
}

ROOT="$(mktemp -d)"
trap 'rm -rf "$ROOT"' EXIT

export HOME="$ROOT/home"
FAKEBIN="$ROOT/fakebin"
STATE="$HOME/.local/state/hammerspoon-back"
REPORTS="$HOME/Library/Logs/DiagnosticReports"
mkdir -p "$FAKEBIN" "$REPORTS"
export PATH="$FAKEBIN:$PATH"
export CALLS="$ROOT/calls" RUNNING="$ROOT/running" OPEN_FAILS="$ROOT/open-fails" LOADED="$ROOT/loaded"

stub() {
	printf '#!/usr/bin/env bash\n%s\n' "$2" > "$FAKEBIN/$1"
	chmod +x "$FAKEBIN/$1"
}
# shellcheck disable=SC2016  # the stubs expand these, not this script
stub pgrep '[ "$*" = "-x Hammerspoon" ] && [ -e "$RUNNING" ]'
# shellcheck disable=SC2016
stub open 'echo "open $*" >> "$CALLS"; [ ! -e "$OPEN_FAILS" ]'
# shellcheck disable=SC2016
stub launchctl 'echo "launchctl $*" >> "$CALLS"; [ "$1" != print ] || [ -e "$LOADED" ]'

calls() { cat "$CALLS" 2> /dev/null; }
opens() { calls | grep -c '^open ' || true; }
# Fixed times, so nothing depends on how fast the test runs.
at() { touch -t "202601010$1" "$2"; }
report() { : > "$REPORTS/$1.ips"; at "$2" "$REPORTS/$1.ips"; }
fresh() {
	rm -rf "$STATE" "$REPORTS" "$CALLS" "$RUNNING" "$OPEN_FAILS"
	mkdir -p "$REPORTS"
}
# Seen running at 01:00, gone since.
ran_then_stopped() {
	fresh
	: > "$RUNNING"
	"$JOB"
	at 100 "$STATE/seen"
	rm "$RUNNING"
}

echo "=== nothing known yet ==="
fresh
report Hammerspoon-old 000
"$JOB"
"$JOB"
assert_eq "an old report starts nothing on the first runs" "0" "$(opens)"

echo
echo "=== running, or quit on purpose ==="
fresh
report Hammerspoon-new 200
: > "$RUNNING"
"$JOB"
assert_eq "nothing is started while it runs" "0" "$(opens)"
ran_then_stopped
"$JOB"
assert_eq "a quit (no report) stays quit" "0" "$(opens)"
report Hammerspoon-earlier 030
report hs-crash 200
"$JOB"
assert_eq "a report older than the last sight, or of hs, is not its crash" "0" "$(opens)"

echo
echo "=== after a crash ==="
ran_then_stopped
report Hammerspoon-crash 200
"$JOB"
assert_eq "started again, in the background" "open -g -a Hammerspoon" "$(calls)"
# Past the five minutes, which would hide a report used twice.
at 100 "$STATE/starts.log"
"$JOB"
assert_eq "one start per report" "1" "$(opens)"

echo
echo "=== a crash loop ==="
touch "$STATE/starts.log"
report Hammerspoon-again 200
at 100 "$STATE/seen"
"$JOB"
assert_eq "no second start within five minutes" "1" "$(opens)"
at 100 "$STATE/starts.log"
at 100 "$STATE/seen"
"$JOB"
assert_eq "...and one after them" "2" "$(opens)"

echo
echo "=== a start that fails ==="
ran_then_stopped
report Hammerspoon-crash 200
: > "$OPEN_FAILS"
"$JOB"
rm "$OPEN_FAILS"
at 100 "$STATE/starts.log"
"$JOB"
assert_eq "is noted as failed" "1" "$(grep -c 'open failed' "$STATE/starts.log")"
assert_eq "is tried again for the same report" "2" "$(opens)"

echo
echo "=== install and remove ==="
fresh
agent="$HOME/Library/LaunchAgents/com.local.HammerspoonBack.plist"
rm -f "$LOADED"
"$JOB" install
assert_eq "install links the agent" "$HOME/dotfiles/macos/com.local.HammerspoonBack.plist" "$(readlink "$agent")"
assert_eq "...and loads it" "launchctl bootstrap gui/$(id -u) $agent" "$(calls | tail -n 1)"
: > "$LOADED"
: > "$CALLS"
"$JOB" install
assert_eq "a second install loads nothing" "0" "$(calls | grep -c bootstrap || true)"
: > "$CALLS"
"$JOB" remove
assert_eq "remove unloads it" "launchctl bootout gui/$(id -u)/com.local.HammerspoonBack" "$(calls)"
assert_eq "...and unlinks it" "false" "$([ -L "$agent" ] && echo true || echo false)"
"$JOB" bogus > /dev/null 2>&1
assert_eq "an unknown word is a usage error" "2" "$?"

echo
echo "=== the launch agent runs the script ==="
if command -v plutil > /dev/null; then
	assert_eq "the plist is valid" "0" "$(plutil -lint -s "$PLIST"; echo $?)"
	mkdir -p "$HOME/dotfiles/macos"
	ln -sfn "$JOB" "$HOME/dotfiles/macos/hammerspoon-back.sh"
	fresh
	: > "$RUNNING"
	/bin/sh -c "$(plutil -extract ProgramArguments.2 raw "$PLIST")"
	assert_eq "its command finds the script under HOME" "true" "$([ -e "$STATE/seen" ] && echo true || echo false)"
fi

echo
echo "=== summary: $pass passed, $fail failed ==="
[ "$fail" -eq 0 ]
