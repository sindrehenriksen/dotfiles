#!/usr/bin/env bash
# Which account a pass's model calls run on (desk_use_central_account in
# claude/desk-lib/follow.sh, called by desk-run): the config dir of the
# account the config's central_session is running on, read from the
# session reader; the installed CLAUDE_CONFIG_DIR, with a log line saying
# so, when there is no central_session, it is not running or the reader
# names no dir. The call observed is the login check's `auth status`,
# which runs under the pass's CLAUDE_CONFIG_DIR. No live model call.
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
[ -f "\$f" ] || exit 1
[ "\${1:-}" = resolve ] || exit 0
hits="\$(jq -cs --arg t "\$2" '[.[] | select(.id == \$t or .name == \$t)]' "\$f")"
[ "\$(jq length <<< "\$hits")" = 1 ] || exit 1
jq -c '.[0]' <<< "\$hits"
FAKE
chmod +x "$FAKEBIN/session-status.sh"
cat > "$FAKEBIN/claude" << FAKE
#!/usr/bin/env bash
if [ "\${1:-} \${2:-}" = "auth status" ]; then
	echo "\$CLAUDE_CONFIG_DIR" >> "$ROOT/lookups"
	echo '{"loggedIn":true,"authMethod":"claude.ai","loginExpiresAt":"2099-01-01T00:00:00.000Z"}'
fi
FAKE
chmod +x "$FAKEBIN/claude"
export DESK_READER="$FAKEBIN/session-status.sh" PATH="$FAKEBIN:$PATH" DESK_CLAUDE_BIN=claude
export DESK_STATE_DIR="$ROOT/state" DESK_STATUS_FILE="$ROOT/state/status.json" DESK_LOCK_ROOT="$ROOT/state/lock"
export DESK_SCRATCH_ROOT="$ROOT/state/scratch" DESK_RUNS_ROOT="$ROOT/state/runs" DESK_LOG_DIR="$ROOT/state/logs"
export XDG_STATE_HOME="$ROOT/xdg-state" CLAUDE_CONFIG_DIR="$ROOT/seat-a" TZ=UTC

cfg="$ROOT/config.json"
write_cfg() { # central session id, or empty for none
	jq -n --arg central "$1" '{notes_repo: "/nonexistent", files: [], login_check: {},
		passes: {follow: {kind: "follow"}}} + (if $central == "" then {} else {central_session: $central} end)' > "$cfg"
}
session() { # live (true|false), config dir ("" for none)
	jq -cn --arg id "$CENTRAL" --argjson l "$1" --arg d "$2" \
		'{id:$id, name:"central-x", live:$l, duplicate_pids:false} + (if $d == "" then {} else {config_dir:$d} end)' > "$FIX/sessions.jsonl"
}
run() {
	rm -rf "$ROOT/state" "$ROOT/xdg-state" "$ROOT/lookups"
	DESK_CONFIG="$cfg" "$DESK_RUN" follow > "$ROOT/run.out" 2>&1
}
looked_up() { cat "$ROOT/lookups" 2> /dev/null | tr '\n' ' ' | sed 's/ $//'; }

echo "=== the central session runs on another account ==="
write_cfg "$CENTRAL"
session true "$ROOT/seat-b/"
run
assert_eq "the pass's calls use the central session's dir" "$ROOT/seat-b" "$(looked_up)"
assert_contains "the log says which dir replaced the installed one" "account: the central session runs on $ROOT/seat-b" "$(cat "$ROOT/run.out")"

echo "=== the central session runs on the installed account ==="
session true "$ROOT/seat-a"
run
assert_eq "the dir stays" "$ROOT/seat-a" "$(looked_up)"

echo "=== central session not running ==="
session false "$ROOT/seat-b"
run
assert_eq "the installed dir is used" "$ROOT/seat-a" "$(looked_up)"
assert_contains "the log says it stays" "model calls stay on $ROOT/seat-a" "$(cat "$ROOT/run.out")"

echo "=== account cannot be determined ==="
session true ""
run
assert_eq "no dir in the reader's answer: installed dir" "$ROOT/seat-a" "$(looked_up)"
assert_contains "the log says so" "config dir is unknown" "$(cat "$ROOT/run.out")"
session true "$ROOT/does-not-exist"
run
assert_eq "a dir that is not there: installed dir" "$ROOT/seat-a" "$(looked_up)"
rm -f "$FIX/sessions.jsonl"
run
assert_eq "the reader fails: installed dir" "$ROOT/seat-a" "$(looked_up)"

echo "=== no central_session in the config ==="
write_cfg ""
session true "$ROOT/seat-b"
run
assert_eq "the installed dir is used, silently" "$ROOT/seat-a" "$(looked_up)"

echo
echo "=== summary: $pass passed, $fail failed ==="
[ "$fail" -eq 0 ]
