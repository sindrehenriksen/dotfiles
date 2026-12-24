#!/usr/bin/env bash
# Exercises claude/hooks/prompting-shapes.sh against invented PreToolUse
# input. The commands are only ever JSON strings fed to the hook: nothing
# here runs them. PROMPTING_SHAPES_HOOK points the suite at another
# program, to show that the deny cases fail when the hook does nothing.
set -u

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOOK="${PROMPTING_SHAPES_HOOK:-$HERE/../hooks/prompting-shapes.sh}"

pass=0
fail=0
ok()  { pass=$((pass + 1)); printf 'ok   - %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf 'FAIL - %s\n' "$1"; }

# expect <allow|deny> <label> <command text> [tool, default Bash]
expect() {
    local want="$1" label="$2" out got=allow
    out=$(jq -nc --arg t "${4:-Bash}" --arg c "$3" \
        '{hook_event_name: "PreToolUse", tool_name: $t, tool_input: {command: $c}}' | "$HOOK")
    [[ $out == *'"permissionDecision":"deny"'* ]] && got=deny
    if [ "$got" = "$want" ]; then ok "$label"; else bad "$label (got $got)"; fi
}

# expect_silent <label> <raw stdin>: exit 0 and no output.
expect_silent() {
    local out rc
    out=$(printf '%s' "$2" | "$HOOK")
    rc=$?
    if [ "$rc" -eq 0 ] && [ -z "$out" ]; then ok "$1"; else bad "$1 (rc $rc, out '$out')"; fi
}

NL=$'\n'

# rm on a variable path whose one last component is expanded or globbed: deny
expect deny  "rm \$L/\$f.md"                 'rm $L/$f.md'
expect deny  "rm \$O/*"                      'rm $O/*'
expect deny  "rm \$S/*.bak"                  'rm -f $S/*.bak'
expect deny  "rm \"\$D\"/*.png"              'rm "$D"/*.png'
expect deny  "rm \$D/"                       'rm -r $D/'
expect deny  "rm \"\${TMP}/\$a\""           'rm -r "${TMP}/$a"'
expect deny  "rm \"\$D/\$x\" (quoted)"       'rm "$D/$x"'
expect deny  "rm \"\$D\"/?x"                  'rm "$D"/?x'
expect deny  "rm in a quoted \$( )"          'echo "$(rm $A/$b)"'
expect deny  "rm -- \$D/\$x"                   'rm -- $D/$x'
expect deny  "second argument"               'rm a.txt $D/$x'
expect deny  "/bin/rm"                       '/bin/rm $D/$x'
expect deny  "after &&"                      'cd x && rm $D/$x'
expect deny  "after ||"                      'false || rm $D/$x'
expect deny  "after ;"                       'true; rm $D/$x'
expect deny  "after pipe"                    'echo a | rm $D/$x'
expect deny  "after newline"                 "echo a${NL}rm \$D/\$x"
expect deny  "in for loop"                   'for f in a b; do rm $L/$f.md; done'
expect deny  "in if"                         'if true; then rm -f $A/$b; fi'
expect deny  "in \$( )"                      'echo $(rm $A/$b)'
expect deny  "in backticks"                  'echo `rm $A/$b`'
expect deny  "in subshell"                   '(rm $A/$b)'
expect deny  "after sudo"                    'sudo rm -rf $A/$b'
expect deny  "after env X=y"                 'env X=y rm $A/$b'
expect deny  "after command"                 'command rm $A/$b'
expect deny  "after xargs with flags"        'ls | xargs -n 1 -I{} rm $A/$b'
expect deny  "after assignment prefix"       'X=1 rm $A/$b'
expect deny  "tab separated"                 $'rm\t$A/$b'
expect deny  "after a quoted string"         'echo "a b" && rm $A/$b'
expect deny  "heredoc, then loop with rm" \
    "cat > /tmp/x.md <<'EOF'${NL}Avoid find -exec and rm \$X/y here.${NL}EOF${NL}for f in a b; do${NL}  rm \$L/\$f.md${NL}done"
expect deny  "unquoted heredoc, then rm"     "cat <<EOF${NL}rm \$X/y${NL}EOF${NL}rm \$A/\$b"
expect deny  "<<- heredoc, then rm"          "cat <<-EOF${NL}	rm \$X/y${NL}	EOF${NL}rm \$A/\$b"
expect deny  "heredoc piped on, then rm"     "cat <<EOF | rg x${NL}text${NL}EOF${NL}rm \$A/\$b"
expect deny  "shift arithmetic is no heredoc" 'echo $((1 << 2)); rm $A/$b'

# rm that is fine: allow
expect allow "literal name under a variable"  'rm $W/frontend/e2e/x.ts'
expect allow "rm \$D/x"                      'rm $D/x'
expect allow "rm \"\$d/a\""                  'rm "$d/a"'
expect allow "rm -rf \"\$DIR\"/x"            'rm -rf "$DIR"/x'
expect allow "glob below a deeper path"      'rm $D/a/*.png'
expect allow "glob inside quotes is literal" 'rm "$D/*.png"'
expect allow "literal prefix before glob"    'rm $S/smoke*'
expect allow "literal prefix, dash, glob"    'rm -f $D/b-*'
expect deny  "expansion first, then text"    'rm $S/$c'
expect allow "inner \$( ) in a quoted \$( )" \
    "gh pr comment 1 --body \"\$(printf '%s\\n' \$(git rev-parse HEAD); cat <<'EOF'${NL}Say \"no\" to \`rm \$X/\$y\`${NL}EOF${NL})\""
expect allow "subshell and \$(( )) in a quoted \$( )" \
    "x=\"\$( (echo \$((1+1))) ; cat <<'EOF'${NL}Say \"no\" to \`rm \$X/\$y\`${NL}EOF${NL})\""
expect allow "escaped glob"                 'rm $D/\*.png'
expect allow "array literal, rm"             'cmd=(rm $D/$x)'
expect allow "array literal, find"           'args=(find . -delete)'
expect allow "array append"                  'cmd+=(rm $D/$x); echo done'
expect allow "heredoc in quoted \$( ), quote in body" \
    "git commit -m \"\$(cat <<'EOF'${NL}Deny \"unsafe shapes${NL}${NL}rm \$X/\$y prompts${NL}EOF${NL})\""
expect allow "heredoc in quoted \$( ), backticks in body" \
    "git commit -m \"\$(cat <<'EOF'${NL}Say \"use \`rm \$X/\$y\` never\" here${NL}EOF${NL})\""
expect allow "gh pr create body heredoc" \
    "gh pr create --title t --body \"\$(cat <<'EOF'${NL}A 27\" screen and more.${NL}${NL}- \`find . -name x -delete\` is refused${NL}EOF${NL})\""
expect deny  "rm after a quoted \$( ) heredoc" \
    "git commit -m \"\$(cat <<'EOF'${NL}A \"b${NL}EOF${NL})\" && rm \$A/\$b"
expect allow "rm \"\${L:?}\"/\"\${f:?}\".md" 'rm "${L:?}"/"${f:?}".md'
expect allow "rm \"\${L:?}/x\""              'rm "${L:?}/x"'
expect allow "literal path"                  'rm /tmp/x/y.md'
expect allow "relative literal path"         'rm ./x.md'
expect allow "variable without a slash"      'rm "$file"'
expect allow "bare variable"                 'rm -f $file'
expect allow "\$HOME path"                   'rm $HOME/x'
expect allow "\"\$HOME\" path"               'rm -rf "$HOME"/.cache/x'
expect allow "git rm"                        'git rm $A/b'
expect allow "escaped dollar"                'rm \$X/y'
expect allow "single-quoted dollar"          "rm '\$X/y'"
expect allow "echo of rm"                    "echo 'rm \$X/y'"
expect allow "double-quoted mention"         'git commit -m "Avoid rm $X/y"'
expect allow "comment"                       'ls # rm $X/y'
expect allow "comment line"                  "# rm \$X/y${NL}ls"
expect allow "heredoc mention only"          "cat <<'EOF'${NL}rm \$X/y${NL}EOF"
expect allow "heredoc mention, <<-"          "cat <<-EOF${NL}	rm \$X/y${NL}	EOF"
expect allow "heredoc then harmless rm"      "cat <<EOF${NL}rm \$X/y${NL}EOF${NL}rm -f /tmp/a"
expect allow "rm as an argument"             'echo rm $X/y'
expect allow "rm in a word"                  'perform $X/y; format $X/y'
expect allow "unterminated heredoc"          "cat <<EOF${NL}rm \$X/y"

# find that executes or deletes: deny
expect deny  "find -exec"                    'find . -name "*.md" -exec rm {} \;'
expect deny  "find -exec +"                  'find . -type f -exec ls -l {} +'
expect deny  "find -execdir"                 'find . -execdir ls {} \;'
expect deny  "find -ok"                      'find . -ok ls {} \;'
expect deny  "find -okdir"                   'find . -okdir ls {} \;'
expect deny  "find -delete"                  'find /tmp/x -name "*.o" -delete'
expect deny  "find -fprint"                  'find . -fprint /tmp/out'
expect deny  "find -fprintf"                 'find . -fprintf /tmp/out "%p\n"'
expect deny  "find -fls"                     'find . -fls /tmp/out'
expect deny  "find after cd &&"              'cd d && find . -delete'
expect deny  "find after pipe"               'echo a | find . -exec ls {} \;'
expect deny  "find in \$( )"                 'x=$(find . -exec echo {} +)'
expect deny  "find after sudo"               'sudo find / -delete'
expect deny  "find after xargs"              'echo . | xargs -I{} find {} -delete'
expect deny  "find after newline"            "echo a${NL}find . -exec ls {} \\;"
expect deny  "find in loop"                  'for d in a b; do find $d -exec ls {} \; ; done'
expect deny  "find after heredoc"            "cat <<'EOF'${NL}text${NL}EOF${NL}find . -delete"
expect deny  "find after a quoted -name"     'find . -name "a b" -exec ls {} \;'

# find that is fine, and mentions: allow
expect allow "find -name"                    'find . -name "*.md"'
expect allow "find -printf"                  'find . -type f -printf "%p\n"'
expect allow "find -print"                   'find . -name x -print'
expect allow "find with a quoted -exec"      'find . -name "-exec"'
expect allow "find with -delete in a pattern" 'find . -name "*-delete*"'
expect allow "commit message mention"        'git commit -m "Avoid find -exec"'
expect allow "echo of find"                  "echo 'find . -exec ls {} \\;'"
expect allow "rg for find"                   "rg 'find .* -exec' docs"
expect allow "rg -g glob"                    "rg -g '*.md' -exec foo"
expect allow "find as an argument"           'echo find . -delete'
expect allow "comment"                       'ls # find . -delete'
expect allow "heredoc mention only"          "cat <<EOF${NL}find . -delete${NL}EOF"
expect allow "findutils-ish word"            'finder . -delete'

# Other input: silent, exit 0
expect allow "non-Bash tool"                 'rm $D/x' Read
expect_silent "malformed JSON"               '{"tool_name": "Bash", "tool_input": {"command": "rm $D/x'
expect_silent "not JSON, names rm"           'rm $D/x'
expect_silent "empty input"                  ''
expect_silent "no command field"             '{"tool_name":"Bash","tool_input":{}}'
expect_silent "command is not a string"      '{"tool_name":"Bash","tool_input":{"command":["rm $D/x"]}}'
expect_silent "fast path, unrelated"         '{"tool_name":"Bash","tool_input":{"command":"ls -la"}}'

printf '%s passed, %s failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
