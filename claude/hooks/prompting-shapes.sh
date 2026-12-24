#!/usr/bin/env bash
# PreToolUse hook (matcher `Bash`): refuses two command shapes that raise a
# permission prompt however the permission mode is set, and tells the agent
# how to write the command so it does not. The prompt reaches the user while
# background sessions work; an agent can nearly always write the command
# another way, and this tells it to. It grants nothing: it only denies.
#
#   rm       with a path argument `$VAR/` or `${VAR}/` (unquoted or quoted)
#            followed by one last component that is empty or starts with a `$`
#            expansion or an unquoted glob: `rm $L/$f.md`, `rm $O/*`,
#            `rm "$D"/*.png`, `rm $D/`. A literal name (`rm $D/x`, `$S/smoke*`), a deeper
#            path (`$D/a/*.png`), `"${L:?}"/x`, `"$D/*.png"` and `$HOME/...`
#            run without a prompt and pass.
#   find     with -exec, -execdir, -ok, -okdir, -delete, -fprint, -fprintf
#            or -fls: the `ask` rules in claude/settings.json.
#
# Not covered on purpose, since they are real questions for the user:
# `gh api` with DELETE, `date --set`, `rg --pre`.
#
# The command is split into words the way the shell would (quotes,
# backslashes, comments, heredoc bodies, $( ), backticks), and only a word in
# command position counts, after `;`, `&&`, `|`, a newline, `do`, `then`, or
# a prefix such as sudo, env, command, xargs, an assignment. Text that only
# mentions the shapes (a heredoc body, a commit message, echo, rg) passes.
# When in doubt, allow.
#
# Fast path: exits in bash, before python starts, unless the raw input has
# `rm` or `find` followed by whitespace. Never fails the session: every
# other path exits 0 silently.
set -u

input="$(cat)"

case "$input" in
*rm\ * | *rm\\t* | *find\ * | *find\\t*) ;;
*) exit 0 ;;
esac
command -v python3 >/dev/null 2>&1 || exit 0

read -r -d '' PY <<'PYEOF'
import json, re, sys

def words_of(s, i=0, nested=False):
    """Split s from i into commands: a list of word lists, and where it
    stopped (after the `)` that closes a nested `$( )`). A word is (text,
    quoted): text has a quoted or escaped `$ * ? [` replaced by NUL, so only
    a live one shows up; quoted says any quoting or escaping was used."""
    cmds, words = [], []
    t, q, has = [], False, False
    pend = []
    n, depth = len(s), 0

    def add(ch, literal=False):
        t.append("\0" if literal and ch in "$*?[" else ch)

    def flush():
        nonlocal t, q, has
        if has:
            words.append(("".join(t), q))
        t, q, has = [], False, False

    def endcmd():
        nonlocal words
        flush()
        if words:
            cmds.append(words)
        words = []

    while i < n:
        c = s[i]
        if c == "\\":
            if i + 1 < n and s[i + 1] == "\n":
                i += 2
                continue
            if i + 1 < n:
                add(s[i + 1], True)
                has = q = True
            i += 2
        elif c == "'":
            j = s.find("'", i + 1)
            j = n if j < 0 else j
            for ch in s[i + 1:j]:
                add(ch, True)
            has = q = True
            i = j + 1
        elif c == '"':
            i += 1
            has = q = True
            while i < n and s[i] != '"':
                if s[i] == "\\" and i + 1 < n and s[i + 1] in '$"\\`\n':
                    if s[i + 1] != "\n":
                        add(s[i + 1], True)
                    i += 2
                elif s[i] == "$" and s[i + 1:i + 2] == "{":
                    j = s.find("}", i)
                    j = n - 1 if j < 0 else j
                    t.extend(s[i:j + 1])
                    i = j + 1
                elif s[i] == "$" and s[i + 1:i + 2] == "(":
                    sub, i = words_of(s, i + 2, True)
                    cmds.extend(sub)
                else:
                    add(s[i], s[i] != "$")
                    i += 1
            i += 1
        elif c == "$" and s.startswith("$((", i):
            paren, j = 0, i + 1
            while j < n:
                paren += (s[j] == "(") - (s[j] == ")")
                j += 1
                if paren == 0:
                    break
            t.extend(s[i:j])
            has = True
            i = j
        elif c == "$" and s.startswith("$(", i):
            endcmd()
            depth += nested
            i += 2
        elif c == "$" and s.startswith("$'", i):
            i += 2
            has = q = True
            while i < n and s[i] != "'":
                if s[i] == "\\" and i + 1 < n:
                    i += 1
                add(s[i], True)
                i += 1
            i += 1
        elif c == "$" and s[i + 1:i + 2] == "{":
            j = s.find("}", i)
            j = n - 1 if j < 0 else j
            t.extend(s[i:j + 1])
            has = True
            i = j + 1
        elif c == "$":
            add("$")
            has = True
            i += 1
        elif c == "(" and re.fullmatch(r"[A-Za-z_]\w*\+?=", "".join(t)):
            _, i = words_of(s, i + 1, True)
            t, q, has = [], False, False
        elif c == ")" and nested and depth == 0:
            endcmd()
            return cmds, i + 1
        elif c == "`" or c in ";&|()":
            if nested and c in "()":
                depth += 1 if c == "(" else -1
            endcmd()
            i += 1
        elif c in " \t":
            flush()
            i += 1
        elif c == "\n":
            endcmd()
            i += 1
            for delim, strip in pend:
                while i < n:
                    j = s.find("\n", i)
                    j = n if j < 0 else j
                    line = s[i:j]
                    i = j + 1
                    if (line.lstrip("\t") if strip else line) == delim:
                        break
            pend = []
        elif c == "#" and not has:
            j = s.find("\n", i)
            i = n if j < 0 else j
        elif c == "<" and s.startswith("<<", i) and not s.startswith("<<<", i):
            j = i + 2
            strip = s[j:j + 1] == "-"
            j += strip
            while j < n and s[j] in " \t":
                j += 1
            d = []
            while j < n and s[j] not in " \t\n;&|()<>":
                if s[j] in "'\"":
                    k = s.find(s[j], j + 1)
                    k = n if k < 0 else k
                    d.extend(s[j + 1:k])
                    j = k + 1
                elif s[j] == "\\":
                    j += 1
                else:
                    d.append(s[j])
                    j += 1
            if d:
                pend.append(("".join(d), strip))
                i = j
            else:
                add(c)
                has = True
                i += 1
        else:
            add(c)
            has = True
            i += 1
    endcmd()
    return cmds, n

# Words that leave the next word in command position.
PREFIX = {"do", "then", "else", "elif", "if", "while", "until", "!", "{",
          "time", "exec", "builtin", "command", "nohup", "nice", "sudo",
          "doas", "env", "xargs"}
FIND_FLAGS = {"-exec", "-execdir", "-ok", "-okdir", "-delete", "-fprint",
              "-fprintf", "-fls"}
# $VAR/ or ${VAR}/, then one last component that is empty, expanded or globbed.
VAR_SLASH = re.compile(r"\$(?:\{(\w+)\}|(\w+))/([^/]*)")
EXPANDED = re.compile(r"[$*?\[]")

def check(cmds):
    for words in cmds:
        k = 0
        while k < len(words):
            text = words[k][0]
            base = text.rsplit("/", 1)[-1]
            if re.match(r"[A-Za-z_]\w*\+?=", text) or base in PREFIX:
                k += 1
                # Options of a prefix word; only xargs' take a separate value.
                while base in PREFIX and k < len(words) and words[k][0].startswith("-"):
                    flag = words[k][0]
                    k += 1 + (base == "xargs" and len(flag) == 2 and flag[1] in "InPLdEsa")
            else:
                break
        if k >= len(words):
            continue
        prog = words[k][0].rsplit("/", 1)[-1]
        rest = words[k + 1:]
        if prog == "rm":
            for text, _ in rest:
                m = VAR_SLASH.fullmatch(text)
                if m and (m.group(1) or m.group(2)) != "HOME" and (
                        not m.group(3) or EXPANDED.match(m.group(3))):
                    return "rm", text
        elif prog == "find":
            for text, quoted in rest:
                if text in FIND_FLAGS and not quoted:
                    return "find", text
    return None

try:
    data = json.loads(sys.stdin.read())
    if data.get("tool_name") != "Bash":
        sys.exit(0)
    cmd = data["tool_input"]["command"]
    hit = check(words_of(cmd)[0]) if isinstance(cmd, str) else None
except Exception:
    sys.exit(0)

if hit:
    what, arg = hit
    arg = arg.replace("\0", "")
    if what == "rm":
        reason = ("`rm %s` raises a permission prompt: the variable could be "
                  "empty, and the last part is expanded or globbed from its start. Use a "
                  "literal path, or `${VAR:?}` so an empty value stops the "
                  "command (`rm \"${L:?}\"/\"${f:?}\".md`); or leave the "
                  "files in the session's temp folder, which is cleaned by "
                  "itself." % arg)
    else:
        reason = ("`find ... %s` raises a permission prompt, and it stays "
                  "refused after a yes. Use `find ... -printf`, `stat` or "
                  "another command on a glob, or `rg -g '<glob>'`. A step "
                  "that truly needs it is run by the user (`! <command>` in "
                  "the prompt): ask for it with what it does and why." % arg)
    print(json.dumps({"hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": "deny",
        "permissionDecisionReason": reason}}, separators=(",", ":")))
PYEOF

# Only valid deny output is passed on, so a stub python prints nothing.
out="$(printf '%s' "$input" | python3 -I -c "$PY" 2>/dev/null)"
case "$out" in
'{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny"'*) printf '%s\n' "$out" ;;
esac
exit 0
