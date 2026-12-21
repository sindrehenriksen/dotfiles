#!/usr/bin/env bash
# .shellrc's `claude` wrapper and claude/claude-resume-name: a resume by id
# passes the session's name (the last custom title in its transcript on the
# seat being launched) as --name, after --settings, which a restart expects
# first; nothing is added when the args name it already, resume by name or
# without an id, run with --print, or the session has no title there, nor
# without the helper on PATH. In bash and zsh, with a temp HOME and a stub
# claude that logs its args.
set -u

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SHELLRC="$HERE/../.shellrc"
HELPER="$HERE/../claude/claude-resume-name"

pass=0
fail=0
ok() { pass=$((pass + 1)); printf 'ok   - %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf 'FAIL - %s\n' "$1"; }
assert_eq() {
	if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (expected [$2], got [$3])"; fi
}

ROOT="$(mktemp -d)"
trap 'rm -rf "$ROOT"' EXIT
H="$ROOT/home"
mkdir -p "$H" "$ROOT/bin" "$ROOT/nobin" "$ROOT/spy"
cat > "$ROOT/bin/claude" << 'STUB'
#!/usr/bin/env bash
printf '%s|' "$@" >> "$LOG"
echo >> "$LOG"
STUB
cp "$ROOT/bin/claude" "$ROOT/nobin/claude"
cp "$ROOT/bin/claude" "$ROOT/spy/claude"
ln -s "$HELPER" "$ROOT/bin/claude-resume-name"
# A helper that only says it was called, for the launches that must not
# pay for a lookup.
printf '#!/usr/bin/env bash\necho called >> "$LOG"\nexit 1\n' > "$ROOT/spy/claude-resume-name"
chmod +x "$ROOT/bin/claude" "$ROOT/nobin/claude" "$ROOT/spy/claude" "$ROOT/spy/claude-resume-name"

NAMED=11111111-1111-4111-8111-111111111111
UNNAMED=22222222-2222-4222-8222-222222222222
ELSEWHERE=33333333-3333-4333-8333-333333333333
QUOTED=44444444-4444-4444-8444-444444444444
mkdir -p "$H/.claude-work-2/projects/-w" "$H/.claude-work/projects/-w"
{
	printf '{"type":"custom-title","customTitle":"old name","sessionId":"%s"}\n' "$NAMED"
	printf '{"type":"user","message":{"content":"hi"}}\n'
	printf '{"type":"ai-title","aiTitle":"an ai title"}\n'
	printf '{"type":"custom-title","customTitle":"build-main","sessionId":"%s"}\n' "$NAMED"
	printf '{"type":"assistant","message":{"content":"mentions \\"type\\":\\"custom-title\\" in text"}}\n'
} > "$H/.claude-work-2/projects/-w/$NAMED.jsonl"
printf '{"type":"ai-title","aiTitle":"only an ai title"}\n' > "$H/.claude-work-2/projects/-w/$UNNAMED.jsonl"
printf '{"type":"custom-title","customTitle":"on seat one"}\n' > "$H/.claude-work/projects/-w/$ELSEWHERE.jsonl"
printf '{"type":"custom-title","customTitle":"it'"'"'s a \\"name\\" with spaces"}\n' > "$H/.claude-work-2/projects/-w/$QUOTED.jsonl"

# in_shell <shell> <bin dir> <script> [VAR=value ...]: what the stubs logged.
in_shell() {
	local sh=$1 bin=$2 script=$3
	shift 3
	: > "$ROOT/log"
	env -i HOME="$H" PATH="$bin:/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin" TERM=dumb LOG="$ROOT/log" "$@" \
		"$sh" -c ". '$SHELLRC' > /dev/null 2>&1; $script" > /dev/null 2>&1
	cat "$ROOT/log"
}

for sh in bash zsh; do
	command -v "$sh" > /dev/null || { echo "skipped: no $sh"; continue; }
	echo "=== $sh ==="
	B="$ROOT/bin"
	assert_eq "$sh: a resume by id passes the session's last custom title" \
		"--name|build-main|--resume|$NAMED|" "$(in_shell "$sh" "$B" "claude-work-2 --resume $NAMED")"
	assert_eq "$sh: ...after --settings, which a restart reads first" \
		"--settings|/s.json|--name|build-main|-r|$NAMED|" "$(in_shell "$sh" "$B" "claude-work-2 -r $NAMED" CLAUDE_WORK_SETTINGS=/s.json)"
	assert_eq "$sh: ...in the --resume=<id> form, other flags kept" \
		"--name|build-main|--model|opus|--resume=$NAMED|" "$(in_shell "$sh" "$B" "claude-work-2 --model opus --resume=$NAMED")"
	assert_eq "$sh: ...and through bare claude on the seat CLAUDE_CONFIG_DIR names" \
		"--name|build-main|--resume|$NAMED|" "$(in_shell "$sh" "$B" "CLAUDE_CONFIG_DIR=$H/.claude-work-2 claude --resume $NAMED")"
	assert_eq "$sh: a name with quotes and spaces arrives whole" \
		"--name|it's a \"name\" with spaces|--resume|$QUOTED|" "$(in_shell "$sh" "$B" "claude-work-2 --resume $QUOTED")"
	assert_eq "$sh: a name passed by hand is left alone" \
		"-n|mine|--resume|$NAMED|" "$(in_shell "$sh" "$B" "claude-work-2 -n mine --resume $NAMED")"
	assert_eq "$sh: ...as is --remote-control <name>" \
		"--remote-control|rc|--resume|$NAMED|" "$(in_shell "$sh" "$B" "claude-work-2 --remote-control rc --resume $NAMED")"
	assert_eq "$sh: --print gets no name" \
		"-p|--resume|$NAMED|hi|" "$(in_shell "$sh" "$B" "claude-work-2 -p --resume $NAMED hi")"
	assert_eq "$sh: a session with only an ai title gets none" \
		"--resume|$UNNAMED|" "$(in_shell "$sh" "$B" "claude-work-2 --resume $UNNAMED")"
	assert_eq "$sh: only the seat being launched is read" \
		"--resume|$ELSEWHERE|" "$(in_shell "$sh" "$B" "claude-work-2 --resume $ELSEWHERE")"
	assert_eq "$sh: a resume by name or through the picker gets none" \
		"--resume|build-main|
-r|" "$(in_shell "$sh" "$B" "claude-work-2 --resume build-main; claude-work-2 -r")"
	assert_eq "$sh: a launch that resumes nothing does not look" \
		"--model|opus|hi|" "$(in_shell "$sh" "$ROOT/spy" "claude-work-2 --model opus hi")"
	assert_eq "$sh: without the helper the resume is as before" \
		"--resume|$NAMED|" "$(in_shell "$sh" "$ROOT/nobin" "claude-work-2 --resume $NAMED")"
done

echo
echo "=== summary: $pass passed, $fail failed ==="
[ "$fail" -eq 0 ]
