#!/usr/bin/env bash
# .shellrc's `claude` wrapper and claude-trust: a work launch syncs that
# seat's trust first and goes ahead whatever the sync does; a personal launch
# never runs it; with no claude-trust on PATH the launch is as before. In bash
# and zsh, with a temp HOME and stubs for claude and claude-trust that log
# how they were started.
set -u

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SHELLRC="$HERE/../.shellrc"

pass=0
fail=0
ok() { pass=$((pass + 1)); printf 'ok   - %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf 'FAIL - %s\n' "$1"; }
assert_eq() {
	if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (expected [$2], got [$3])"; fi
}

ROOT="$(mktemp -d)"
trap 'rm -rf "$ROOT"' EXIT
mkdir -p "$ROOT/home" "$ROOT/bin" "$ROOT/nobin"
cat > "$ROOT/bin/claude" << 'STUB'
#!/usr/bin/env bash
echo "claude ${CLAUDE_CONFIG_DIR##*/}" >> "$LOG"
STUB
cat > "$ROOT/bin/claude-trust" << 'STUB'
#!/usr/bin/env bash
echo "trust $* wait=${CLAUDE_TRUST_LOCK_WAIT:-}" | sed "s|$HOME/||" >> "$LOG"
exit "${TRUST_RC:-0}"
STUB
cp "$ROOT/bin/claude" "$ROOT/nobin/claude"
chmod +x "$ROOT/bin/claude" "$ROOT/bin/claude-trust" "$ROOT/nobin/claude"

# in_shell <shell> <bin dir> <script> [VAR=value ...]: what the stubs logged.
in_shell() {
	local sh=$1 bin=$2 script=$3
	shift 3
	: > "$ROOT/log"
	env -i HOME="$ROOT/home" PATH="$bin:/usr/bin:/bin" TERM=dumb LOG="$ROOT/log" "$@" \
		"$sh" -c ". '$SHELLRC' > /dev/null 2>&1; $script" > /dev/null 2>&1
	cat "$ROOT/log"
}

for sh in bash zsh; do
	command -v "$sh" > /dev/null || { echo "skipped: no $sh"; continue; }
	echo "=== $sh ==="
	assert_eq "$sh: a work launch syncs that seat first, waiting briefly for its lock" \
		"trust sync --quiet --seat .claude-work-2 wait=2
claude .claude-work-2" "$(in_shell "$sh" "$ROOT/bin" 'claude-work-2')"
	assert_eq "$sh: a failed sync does not stop the launch" \
		"trust sync --quiet --seat .claude-work wait=2
claude .claude-work" "$(in_shell "$sh" "$ROOT/bin" 'claude-work' TRUST_RC=1)"
	assert_eq "$sh: a personal launch never syncs" \
		"claude .claude" "$(in_shell "$sh" "$ROOT/bin" 'claude-personal')"
	assert_eq "$sh: without claude-trust the launch is as before" \
		"claude .claude-work-3" "$(in_shell "$sh" "$ROOT/nobin" 'claude-work-3')"
done

echo
echo "=== summary: $pass passed, $fail failed ==="
[ "$fail" -eq 0 ]
