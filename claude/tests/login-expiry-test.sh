#!/usr/bin/env bash
# Exercises claude/login-expiry.sh against a fake `claude auth status` and a
# throwaway state directory: what it reads from the status, the cache and
# when it is trusted, the detached refresh, and that nothing the status
# carries about the account is kept.
set -u

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HELPER="$HERE/../login-expiry.sh"

pass=0
fail=0
ok()  { pass=$((pass + 1)); printf 'ok   - %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf 'FAIL - %s\n' "$1"; }
check() { if eval "$2"; then ok "$1"; else bad "$1"; fi; }

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

export XDG_STATE_HOME="$TMP/state"
STATE="$XDG_STATE_HOME/claude"
NOW=1900000000
export LOGIN_EXPIRY_NOW=$NOW

# FAKE_AUTH: login (ends at $FAKE_ENDS, an ISO date), out, old (a claude.ai
# login without loginExpiresAt), apikey, garbage, fail, slow (writes its pid
# and hangs), login-hang (a login, then hangs).
cat >"$TMP/claude" <<EOF
#!/usr/bin/env bash
echo "\${CLAUDE_CONFIG_DIR-<unset>} \$*" >>"$TMP/runs"
case "\${FAKE_AUTH:-login}" in
    login) printf '{"loggedIn":true,"authMethod":"claude.ai","email":"someone@example.invalid","orgName":"Example Org","loginExpiresAt":"%s"}\n' "\$FAKE_ENDS" ;;
    login-hang)
        printf '{"loggedIn":true,"authMethod":"claude.ai","email":"someone@example.invalid","loginExpiresAt":"%s"}\n' "\$FAKE_ENDS"
        exec sleep 3 ;;
    out) echo '{"loggedIn":false,"authMethod":"none"}' ;;
    old) echo '{"loggedIn":true,"authMethod":"claude.ai","email":"someone@example.invalid"}' ;;
    apikey) echo '{"loggedIn":true,"authMethod":"api_key"}' ;;
    garbage) echo 'not json someone@example.invalid' ;;
    fail) exit 1 ;;
    slow) echo \$\$ >"$TMP/slow-pid"; exec sleep 5 ;;
esac
EOF
chmod +x "$TMP/claude"
export LOGIN_EXPIRY_CLAUDE_BIN="$TMP/claude"

iso() { # epoch -> ISO 8601 UTC with milliseconds, as Claude Code prints it
    if [ "$(uname)" = Linux ]; then date -u -d "@$1" +%Y-%m-%dT%H:%M:%S.000Z; else date -u -r "$1" +%Y-%m-%dT%H:%M:%S.000Z; fi
}
runs() { [ -f "$TMP/runs" ] && wc -l <"$TMP/runs" | tr -d ' ' || echo 0; }
reset() { rm -rf "$STATE" "$TMP/runs"; }
ends_in() { export FAKE_ENDS; FAKE_ENDS=$(iso $((NOW + $1))); }

reset
ends_in $((30 * 86400))
out=$(bash "$HELPER" "$TMP/seat")
check "a login 30 days out is ok, with its end" '[ "$out" = "ok $((NOW + 30 * 86400))" ]'
check "the lookup ran under that config dir" '[ "$(cat "$TMP/runs")" = "$TMP/seat auth status" ]'
check "and is cached under the name of the dir" '[ -f "$STATE/login-expiry-seat" ]'
check "the email and organization of the account are kept nowhere" '! grep -rq -e example.invalid -e "Example Org" "$STATE"'

ends_in $((7 * 86400))
out=$(bash "$HELPER" "$TMP/seat")
check "a fresh ok answer is used without a lookup" '[ "$(runs)" = 1 ] && [ "$out" = "ok $((NOW + 30 * 86400))" ]'
out=$(LOGIN_EXPIRY_NOW=$((NOW + 86400)) bash "$HELPER" "$TMP/seat")
check "an ok answer a day old is looked up again" '[ "$(runs)" = 2 ] && [ "$out" = "soon $((NOW + 7 * 86400))" ]'

reset
ends_in $((7 * 86400 + 1800))
bash "$HELPER" "$TMP/seat" >/dev/null
out=$(LOGIN_EXPIRY_NOW=$((NOW + 2400)) bash "$HELPER" "$TMP/seat")
check "the state is worked out at each read, so a cached end comes within the window as time passes" \
    '[ "$(runs)" = 1 ] && [ "$out" = "soon $((NOW + 7 * 86400 + 1800))" ]'

reset
ends_in $((7 * 86400))
bash "$HELPER" "$TMP/seat" >/dev/null
out=$(LOGIN_EXPIRY_NOW=$((NOW + 1800)) bash "$HELPER" "$TMP/seat")
check "inside the window an answer half an hour old still holds" '[ "$(runs)" = 1 ]'
ends_in $((28 * 86400))
out=$(LOGIN_EXPIRY_NOW=$((NOW + 3600)) bash "$HELPER" "$TMP/seat")
check "...and an hour old is looked up again, so a /login shows within the hour" '[ "$(runs)" = 2 ] && [ "$out" = "ok $((NOW + 28 * 86400))" ]'
out=$(bash "$HELPER" --now "$TMP/seat")
check "--now looks up whatever the cache holds" '[ "$(runs)" = 3 ]'

reset
ends_in -60
out=$(bash "$HELPER" "$TMP/seat")
check "an end in the past is expired" '[ "$out" = "expired $((NOW - 60))" ]'
ends_in $((7 * 86400 + 60))
out=$(bash "$HELPER" --now "$TMP/seat")
check "a minute more than seven days is ok" '[ "${out%% *}" = ok ]'
ends_in $((7 * 86400))
out=$(bash "$HELPER" --now "$TMP/seat")
check "seven days is soon" '[ "${out%% *}" = soon ]'

reset
out=$(FAKE_AUTH=out bash "$HELPER" "$TMP/seat")
check "loggedIn false is out" '[ "$out" = "out -" ]'
out=$(FAKE_AUTH=apikey bash "$HELPER" --now "$TMP/seat")
check "a login with no fixed end is none" '[ "$out" = "none -" ]'
out=$(FAKE_AUTH=old bash "$HELPER" --now "$TMP/seat")
check "a claude.ai login without loginExpiresAt is unknown, saying so" '[[ $out == "unknown - claude auth status has no loginExpiresAt"* ]]'
out=$(FAKE_AUTH=garbage bash "$HELPER" --now "$TMP/seat")
check "output that is not JSON is unknown" '[[ $out == "unknown - claude auth status gave no status"* ]]'
check "...and none of it is kept" '! grep -rq example.invalid "$STATE"'
out=$(FAKE_AUTH=fail bash "$HELPER" --now "$TMP/seat")
check "a failed lookup is unknown, with its exit" '[ "$out" = "unknown - claude auth status gave no status (exit 1)" ]'
out=$(LOGIN_EXPIRY_CLAUDE_BIN="$TMP/missing" bash "$HELPER" --now "$TMP/seat")
check "no claude is unknown, saying so" '[ "$out" = "unknown - $TMP/missing is not on PATH" ]'
start=$SECONDS
out=$(FAKE_AUTH=slow LOGIN_EXPIRY_TIMEOUT_SECS=1 bash "$HELPER" --now "$TMP/seat")
check "a lookup that hangs is given up on" '[ "$out" = "unknown - claude auth status did not answer within 1s" ] && [ $((SECONDS - start)) -lt 4 ]'
check "...and its claude ended" '! kill -0 "$(cat "$TMP/slow-pid")" 2>/dev/null'

reset
mkdir -p "$TMP/tmpdir"
ends_in $((5 * 86400))
FAKE_AUTH=login-hang TMPDIR="$TMP/tmpdir" bash "$HELPER" --now "$TMP/seat" >/dev/null &
helper=$!
sleep 1
kill -9 "$helper" 2>/dev/null
wait "$helper" 2>/dev/null
check "a lookup killed halfway leaves nothing of the account on disk" '! grep -rqs example.invalid "$TMP/tmpdir" "$STATE"'

for line in "$NOW login x" "$NOW login 1x"; do
    reset
    ends_in $((30 * 86400))
    mkdir -p "$STATE"
    printf '%s\n' "$line" >"$STATE/login-expiry-seat"
    out=$(bash "$HELPER" "$TMP/seat" 2>&1)
    check "a cache line '$line' counts as none, and is looked up again" '[ "$out" = "ok $((NOW + 30 * 86400))" ] && [ "$(runs)" = 1 ]'
done

reset
out=$(CLAUDE_CONFIG_DIR="$TMP/seat2" bash "$HELPER")
check "the dir defaults to CLAUDE_CONFIG_DIR" '[ "$(cat "$TMP/runs")" = "$TMP/seat2 auth status" ] && [ -f "$STATE/login-expiry-seat2" ]'
reset
out=$(env -u CLAUDE_CONFIG_DIR bash "$HELPER")
check "with none, the lookup runs without one, cached apart" '[ "$(cat "$TMP/runs")" = "<unset> auth status" ] && [ -f "$STATE/login-expiry" ]'

# --no-wait: never runs the lookup in the foreground.
reset
ends_in $((5 * 86400))
: >"$TMP/hold"
cat >"$TMP/claude-held" <<EOF
#!/usr/bin/env bash
for _ in \$(seq 1 100); do [ -e "$TMP/hold" ] || break; sleep 0.05; done
exec "$TMP/claude" "\$@"
EOF
chmod +x "$TMP/claude-held"
settle() { local i; rm -f "$TMP/hold"; for i in $(seq 1 50); do [ -d "$STATE/login-expiry-seat.lock" ] || return 0; sleep 0.1; done; }
out=$(LOGIN_EXPIRY_CLAUDE_BIN="$TMP/claude-held" bash "$HELPER" --no-wait "$TMP/seat")
out2=$(LOGIN_EXPIRY_CLAUDE_BIN="$TMP/claude-held" bash "$HELPER" --no-wait "$TMP/seat")
check "--no-wait with no cache prints nothing at once" '[ -z "$out" ] && [ -z "$out2" ]'
settle
check "...and one detached lookup fills the cache" '[ "$(runs)" = 1 ] && [ "$(bash "$HELPER" --no-wait "$TMP/seat")" = "soon $((NOW + 5 * 86400))" ]'
out=$(LOGIN_EXPIRY_NOW=$((NOW + 7200)) bash "$HELPER" --no-wait "$TMP/seat")
check "a stale cache is printed as it stands" '[ "$out" = "soon $((NOW + 5 * 86400))" ]'
settle
check "...and refreshed behind it" '[ "$(runs)" = 2 ]'

printf '\n%d passed, %d failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
