#!/usr/bin/env bash
# .shellrc's `claude` functions inside a desk surface slot (desk-surface/
# README.md, "Slots and terminals"): with $DESK_SURFACE_PLUGIN set, as the
# desk sets it for every slot's shell, claude gets the desk's hooks plugin,
# so the desk learns which session runs in the slot. Outside the desk, and
# for a claude started from inside a Claude Code session (CLAUDECODE), the
# arguments are exactly what they always were. In bash and zsh. HOME is a
# temp dir, so no ~/.shellrc.early, secrets file or mise is read, and
# `claude` is a stub that prints its arguments, one per line.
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
mkdir -p "$ROOT/home" "$ROOT/bin"
cat > "$ROOT/bin/claude" << 'STUB'
#!/usr/bin/env bash
if [ -n "${SHOW:-}" ]; then printf '%s\n%s\n' "${VISUAL:-}" "${__DESK_OWNER_VISUAL:-}"; else printf '%s\n' "$*"; fi
STUB
chmod +x "$ROOT/bin/claude"

# in_shell <shell> <script> [VAR=value ...]
in_shell() {
	local sh=$1 script=$2
	shift 2
	env -i HOME="$ROOT/home" PATH="$ROOT/bin:/usr/bin:/bin" TERM=dumb CLAUDE_PERSONAL_SETTINGS=/p.json "$@" \
		"$sh" -c ". '$SHELLRC' > /dev/null 2>&1; $script" 2> /dev/null
}

PLUGIN="/state dir/plugin"
EDITOR_SCRIPT="$HERE/../desk-surface/draft-editor.sh"
for sh in bash zsh; do
	command -v "$sh" > /dev/null || { echo "skipped: no $sh"; continue; }
	echo "=== $sh ==="
	assert_eq "$sh: outside the desk, claude gets exactly what it always did" \
		"--settings /p.json --resume abc -n x" "$(in_shell "$sh" 'claude --resume abc -n x')"
	assert_eq "$sh: ...and so do claude-personal and claude-work" \
		"--settings /p.json a
b" "$(in_shell "$sh" 'claude-personal a; claude-work b')"
	assert_eq "$sh: in a desk slot, claude gets the desk's hooks plugin first" \
		"--plugin-dir $PLUGIN --settings /p.json --resume abc" "$(in_shell "$sh" 'claude --resume abc' DESK_SURFACE_PLUGIN="$PLUGIN")"
	assert_eq "$sh: ...and so does claude-work" \
		"--plugin-dir $PLUGIN a" "$(in_shell "$sh" 'claude-work a' DESK_SURFACE_PLUGIN="$PLUGIN")"
	assert_eq "$sh: the plugin the desk already passed is not passed twice" \
		"--settings /p.json --session-id u1 --plugin-dir $PLUGIN" "$(in_shell "$sh" 'claude --session-id u1 --plugin-dir "$DESK_SURFACE_PLUGIN"' DESK_SURFACE_PLUGIN="$PLUGIN")"
	assert_eq "$sh: a claude started from inside a Claude Code session in a slot gets no plugin" \
		"--settings /p.json -p hi" "$(in_shell "$sh" 'claude -p hi' DESK_SURFACE_PLUGIN="$PLUGIN" CLAUDECODE=1)"
	assert_eq "$sh: an empty DESK_SURFACE_PLUGIN is no desk" \
		"--settings /p.json a" "$(in_shell "$sh" 'claude a' DESK_SURFACE_PLUGIN=)"

	# The desk's editor (desk-surface/draft-editor.sh) stands in for the
	# owner's in that claude only, which gets to know what it stands in for.
	assert_eq "$sh: in a desk slot, claude's editor is the desk's, the shell's is not" \
		"$EDITOR_SCRIPT|my nvim|my nvim" "$(in_shell "$sh" 'export VISUAL="my nvim"; claude; echo "$VISUAL${__DESK_OWNER_VISUAL:-}"' DESK_SURFACE_PLUGIN="$PLUGIN" DESK_SURFACE_EDITOR="$EDITOR_SCRIPT" SHOW=1 | tr '\n' '|' | sed 's/|$//')"
	assert_eq "$sh: ...a restart's resume line that names it already keeps the owner's" \
		"$EDITOR_SCRIPT|my nvim" "$(in_shell "$sh" '__DESK_OWNER_VISUAL="my nvim" VISUAL="$DESK_SURFACE_EDITOR" claude' DESK_SURFACE_PLUGIN="$PLUGIN" DESK_SURFACE_EDITOR="$EDITOR_SCRIPT" SHOW=1 | tr '\n' '|' | sed 's/|$//')"
	assert_eq "$sh: ...and outside the desk the editor is the owner's" \
		"my nvim|" "$(in_shell "$sh" 'export VISUAL="my nvim"; claude' SHOW=1 | tr '\n' '|' | sed 's/|$//')"
done

echo
echo "=== summary: $pass passed, $fail failed ==="
[ "$fail" -eq 0 ]
