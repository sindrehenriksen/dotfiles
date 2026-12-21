#!/usr/bin/env bash
# .shellrc's desk surface block: inside the desk ($DESK_SURFACE_ID set), the
# `nvim` function starts nvim again, with the same arguments and the view it
# left, when nvim quit for a restart (nvim/lua/desk/surface.lua); with no
# view left, one whose nvim still runs, or a stale one, it runs nvim once.
# Each prompt says when the shell read its files (desk_shell). Outside the
# desk none of it is defined. In bash and zsh. HOME is a temp dir, so no
# ~/.shellrc.early, secrets file or mise is read, and `nvim` is a stub that
# prints its arguments, whether the function's shell pid and a view reached
# its environment, and, when the test asks, leaves the view as nvim would.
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
mkdir -p "$ROOT/home" "$ROOT/bin" "$ROOT/views"

# The stub leaves the view for the shell that ran it ($PPID) on its first
# run only, with its own pid (dead once it ends) or $STUB_PID.
cat > "$ROOT/bin/nvim" << 'STUB'
#!/usr/bin/env bash
echo "ran $* shell-ok=$([ "${__DESK_EDITOR_SHELL:-}" = "$PPID" ] && echo yes || echo no) view=${__DESK_EDITOR_VIEW:-none}"
n=$(cat "$STUB_COUNT" 2> /dev/null || echo 0)
echo $((n + 1)) > "$STUB_COUNT"
if [ "$n" -eq 0 ] && [ -n "${STUB_VIEW:-}" ]; then
	printf '%s\n%s\n' "${STUB_PID:-$$}" "$STUB_VIEW" > "$DESK_EDITOR_RESTART_DIR/$PPID"
	[ -z "${STUB_STAMP:-}" ] || touch -t "$STUB_STAMP" "$DESK_EDITOR_RESTART_DIR/$PPID"
fi
exit "${STUB_RC:-0}"
STUB
chmod +x "$ROOT/bin/nvim"

# in_shell <shell> <script> [VAR=value ...]: a non-interactive shell
# inside the desk.
in_shell() {
	local sh=$1 script=$2
	shift 2
	rm -f "$ROOT/count" "$ROOT"/views/*
	env -i HOME="$ROOT/home" PATH="$ROOT/bin:/usr/bin:/bin" TERM=dumb STUB_COUNT="$ROOT/count" \
		DESK_SURFACE_ID=t1 DESK_EDITOR_RESTART_DIR="$ROOT/views" "$@" \
		"$sh" -c ". '$SHELLRC' > /dev/null 2>&1; PATH=\"$ROOT/bin:\$PATH\"; $script" 2> /dev/null
}

V='{"file":"/n/notes.md","view":{"lnum":42}}'

for sh in bash zsh; do
	command -v "$sh" > /dev/null || {
		echo "skipped: no $sh"
		continue
	}
	echo "=== $sh ==="
	assert_eq "$sh: no view left: nvim runs once, with its shell's pid in its environment, and its status is the function's" \
		"ran -R notes.md shell-ok=yes view=none
rc=3" "$(in_shell "$sh" 'nvim -R notes.md; echo rc=$?' STUB_RC=3)"
	assert_eq "$sh: a view left as it quit: nvim starts again in the same shell, with the same arguments and the view" \
		"ran notes.md shell-ok=yes view=none
ran notes.md shell-ok=yes view=$V
rc=0" "$(in_shell "$sh" 'nvim notes.md; echo rc=$?' STUB_VIEW="$V")"
	assert_eq "$sh: the view is consumed: nothing is left to start a later nvim again" \
		"0" "$(in_shell "$sh" 'nvim a > /dev/null; ls "$DESK_EDITOR_RESTART_DIR" | wc -l | tr -d " "' STUB_VIEW="$V")"
	assert_eq "$sh: a view whose nvim still runs is left" \
		"ran a shell-ok=yes view=none
1" "$(in_shell "$sh" 'sleep 30 & STUB_PID=$! nvim a; ls "$DESK_EDITOR_RESTART_DIR" | wc -l | tr -d " "; kill $!' STUB_VIEW="$V")"
	assert_eq "$sh: a view older than a minute is ignored, and removed" \
		"ran a shell-ok=yes view=none
0" "$(in_shell "$sh" 'nvim a; ls "$DESK_EDITOR_RESTART_DIR" | wc -l | tr -d " "' STUB_VIEW="$V" STUB_STAMP=202001010000)"
	assert_eq "$sh: a view for another shell's pid is not touched" \
		"ran a shell-ok=yes view=none
1" "$(in_shell "$sh" 'printf "1\n{}\n" > "$DESK_EDITOR_RESTART_DIR/1"; nvim a; ls "$DESK_EDITOR_RESTART_DIR" | wc -l | tr -d " "')"
	assert_eq "$sh: outside the desk nvim is the binary, untouched" \
		"ran a shell-ok=no view=none" \
		"$(env -i HOME="$ROOT/home" PATH="$ROOT/bin:/usr/bin:/bin" TERM=dumb STUB_COUNT="$ROOT/count" DESK_EDITOR_RESTART_DIR="$ROOT/views" STUB_VIEW="$V" \
			"$sh" -c ". '$SHELLRC' > /dev/null 2>&1; PATH=\"$ROOT/bin:\$PATH\"; nvim a" 2> /dev/null)"
	rm -f "$ROOT"/views/*
	# An interactive shell's prompt says when it read its files.
	said=$(env -i HOME="$ROOT/home" PATH="$ROOT/bin:/usr/bin:/bin" TERM=dumb DESK_SURFACE_ID=t1 \
		"$sh" -i -c ". '$SHELLRC' > /dev/null 2>&1; __desk-shell-say" 2> /dev/null | LC_ALL=C sed -n 's/.*SetUserVar=desk_shell=\([A-Za-z0-9+\/=]*\).*/\1/p' | base64 -d 2> /dev/null)
	now=$(date +%s)
	if [ -n "$said" ] && [ "$said" -le "$now" ] && [ "$said" -gt $((now - 60)) ]; then
		ok "$sh: an interactive shell says when it read its files, in epoch seconds"
	else
		bad "$sh: an interactive shell says when it read its files (got [$said], now $now)"
	fi
done

echo
echo "=== summary: $pass passed, $fail failed ==="
[ "$fail" -eq 0 ]
