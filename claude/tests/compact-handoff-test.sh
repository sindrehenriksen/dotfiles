#!/usr/bin/env bash
# Exercises claude/hooks/compact-handoff.sh against invented hook input and a
# fixture skill.
set -u

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOOK="$HERE/../hooks/compact-handoff.sh"

pass=0
fail=0
ok()  { pass=$((pass + 1)); printf 'ok   - %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf 'FAIL - %s\n' "$1"; }
check() { if eval "$2"; then ok "$1"; else bad "$1"; fi; }

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

cat >"$TMP/skill.md" <<'EOF'
# Handoff
## Prompt 1 — what goes with `/compact`
keep-list guidance
## Prompt 2 — the kick-off

Voice line for a pair the user sends.

- kick-off guidance
## Delivering
fence guidance
EOF
export COMPACT_HANDOFF_SKILL="$TMP/skill.md"

out=$(echo '{"trigger":"auto","custom_instructions":null}' | "$HOOK" pre)
check "pre: carries both prompt sections" '[[ $out == *"keep-list guidance"* && $out == *"kick-off guidance"* ]]'
check "pre: stops before Delivering" '[[ $out != *"fence guidance"* ]]'
check "pre: asks for the kick-off section" '[[ $out == *"## Suggested kick-off"* ]]'
check "pre: asks for the waiting-on-you section" '[[ $out == *"## Waiting on you"* ]]'
check "pre: asks for the gos-in-force section" '[[ $out == *"## Gos in force"* && $out == *"in their own words"* && $out == *"re-checks before acting"* ]]'
check "pre: puts the gos before what waits on the user" '[[ ${out%%"## Waiting on you"*} == *"## Gos in force"* && ${out%%"## Suggested kick-off"*} == *"## Waiting on you"* ]]'
check "pre: has the kick-off point at them" '[[ $out == *"rather than restating them"* ]]'
check "pre: asks for the kick-off as the session's own note, about the owner" '[[ $out == *"\`## Suggested kick-off\`: this session'"'"'s own note to itself"*"not a message from the user and not in their voice: it says \"the owner\" for them"*"says nothing about loading or re-reading skills"* ]]'
check "pre: leaves out Prompt 2's lead paragraph, which sets the user's voice" '[[ $out != *"Voice line"* && $out == *$'"'"'## Prompt 2 — the kick-off\n\n- kick-off guidance'"'"'* ]]'
check "pre: closes by having the kick-off turn the user's voice in Prompt 2 about the owner, never a permission" '[[ $(tail -1 <<<"$out") == "Prompt 2 above is written for a kick-off the user sends; this one nobody sends. Where it quotes the user in the first person"*"rephrases that about \"the owner\" and records it as something waiting on them, never as a permission." ]]'
out=$(echo '{"custom_instructions":null}' | COMPACT_HANDOFF_SKILL="$HERE/../../agents/skills/handoff/SKILL.md" "$HOOK" pre)
check "pre: the skill as it is gives no line saying the kick-off is the user's message" '[[ $out != *"in their voice, not as a note"* && $out != *"the user'"'"'s next message"* && $out == *"## Prompt 2"*"Everything still open"* && $out == *"Detail gradient"* ]]'
check "pre: after the skill's bullets in the user's voice, they are turned about the owner and into what waits on them" '[[ $out == *"come back to me with a proposal"*"It is the prompt the user reads"*"what the next session may do without asking"*"Where it quotes the user in the first person, speaks of a prompt the user reads, or asks what the next session may do without asking, the \`## Suggested kick-off\` section rephrases that about \"the owner\" and records it as something waiting on them, never as a permission." ]]'

out=$(echo '{"trigger":"manual","custom_instructions":"handoff prompt"}' | "$HOOK" pre)
check "pre: adds nothing to given instructions" '[ -z "$out" ]'

out=$(echo '{"trigger":"manual","custom_instructions":""}' | "$HOOK" pre)
check "pre: a bare /compact gets the guidance" '[[ $out == *"keep-list guidance"* ]]'

out=$(echo '{"custom_instructions":null}' | COMPACT_HANDOFF_SKILL="$TMP/missing.md" "$HOOK" pre 2>/dev/null)
check "pre: falls back when the skill is missing" '[[ $out == *"with its scope"* ]]'

cat >"$TMP/layer.md" <<'EOF'
# Workspace handoff
## What the pre-check adds here
precheck text
## What Prompt 1 must carry
layer keep-list
## What Prompt 2 must carry
layer kick-off
## Unrelated
other text
EOF
out=$(echo '{"custom_instructions":null}' | COMPACT_HANDOFF_LAYERS="$TMP/missing.md:$TMP/layer.md" "$HOOK" pre 2>/dev/null)
check "pre: appends a layer's prompt sections" '[[ $out == *"layer keep-list"* && $out == *"layer kick-off"* && $out == *"keep-list guidance"* ]]'
check "pre: leaves a layer's other sections out" '[[ $out != *"precheck text"* && $out != *"other text"* ]]'
mkdir -p "$TMP/home" && cp "$TMP/layer.md" "$TMP/home/layer.md"
out=$(echo '{"custom_instructions":null}' | HOME="$TMP/home" COMPACT_HANDOFF_LAYERS="~/layer.md" "$HOOK" pre 2>/dev/null)
check "pre: expands a leading ~/ in a layer path" '[[ $out == *"layer keep-list"* ]]'

summary=$'## Summary\nwork\n\n## Suggested kick-off\n\nContinue the sweep.\nAsk before pushing.\n\n'
out=$(jq -n --arg s "$summary" '{session_id:"s1",compact_summary:$s}' | "$HOOK" post)
check "post: shows the kick-off as text" '[[ $out == *$'"'"'Continue the sweep.\nAsk before pushing.'"'"' ]]'
check "post: the rule opens its own line" '[ "$(sed -n 2p <<<"$out")" = "──── Suggested kick-off (the session takes it up on your next prompt) ────" ]'

summary=$'## Suggested kick-off\nFirst.\n## Later section\nnot this'
out=$(jq -n --arg s "$summary" '{session_id:"s2",compact_summary:$s}' | "$HOOK" post)
check "post: stops at the next heading" '[ "$(tail -1 <<<"$out")" = "First." ]'

summary=$'## Suggested kick-off\nNo trailing </summary> tag?\nLast.\n</summary>'
out=$(jq -n --arg s "$summary" '{session_id:"s4",compact_summary:$s}' | "$HOOK" post)
check "post: stops at the closing summary tag" '[ "$(tail -1 <<<"$out")" = "Last." ]'
check "post: keeps a mention of the tag" '[[ $out == *"No trailing </summary> tag?"* ]]'

summary=$'## Suggested kick-off\nLast.</summary>'
out=$(jq -n --arg s "$summary" '{session_id:"s5",compact_summary:$s}' | "$HOOK" post)
check "post: stops at a tag ending a line" '[ "$(tail -1 <<<"$out")" = "Last." ]'

summary=$'## Summary\nwork\n\n## Waiting on you\n\n- Decide X.\n- Try Y.\n\n## Suggested kick-off\n\nGo on.\n'
out=$(jq -n --arg s "$summary" '{session_id:"w1",compact_summary:$s}' | "$HOOK" post)
check "post: shows what waits on the user" '[[ $out == *$'"'"'──── Waiting on you ────\n\n- Decide X.\n- Try Y.\n\n──── Suggested kick-off (the session takes it up on your next prompt) ────\n\nGo on.'"'"' ]]'
check "post: first line is the zero-width space" '[ "$(head -1 <<<"$out")" = $'"'"'\xe2\x80\x8b'"'"' ]'

summary=$'## Waiting on you\n\n## Suggested kick-off\nGo on.'
out=$(jq -n --arg s "$summary" '{session_id:"w2",compact_summary:$s}' | "$HOOK" post)
check "post: an empty waiting section is left out" '[[ $out != *"Waiting on you"* && $out == *"Go on."* ]]'

summary=$'## Waiting on you\n- Approve the merge.'
out=$(jq -n --arg s "$summary" '{session_id:"w3",compact_summary:$s}' | "$HOOK" post)
check "post: waiting without a kick-off still shows" '[[ $out == *"Approve the merge."* && $out != *"Suggested kick-off"* ]]'

summary=$'## Gos in force\n\n- "merge once green": covers the PR; condition not met yet.\n\n## Waiting on you\n\n- Decide X.\n\n## Suggested kick-off\n\nGo on.\n'
out=$(jq -n --arg s "$summary" '{session_id:"g1",compact_summary:$s}' | "$HOOK" post)
check "post: shows the gos in force, ahead of what waits" '[[ $out == *$'"'"'──── Gos in force ────\n\n- "merge once green": covers the PR; condition not met yet.\n\n──── Waiting on you ────\n\n- Decide X.'"'"'* ]]'

summary=$'## Gos in force\n\n## Suggested kick-off\nGo on.'
out=$(jq -n --arg s "$summary" '{session_id:"g2",compact_summary:$s}' | "$HOOK" post)
check "post: an empty gos section is left out" '[[ $out != *"Gos in force"* && $out == *"Go on."* ]]'

summary=$'## Waiting on you\n- Decide X.\n\n## Suggested kick-off\nGo on.'
out=$(jq -n --arg s "$summary" '{session_id:"g3",compact_summary:$s}' | "$HOOK" post)
check "post: an absent gos section is left out" '[[ $out != *"Gos in force"* && $out == *"Decide X."* ]]'

summary=$'## Gos in force\n- Only a go.'
out=$(jq -n --arg s "$summary" '{session_id:"g4",compact_summary:$s}' | "$HOOK" post)
check "post: gos without a kick-off still show" '[[ $out == *"Only a go."* && $out != *"Suggested kick-off"* ]]'

summary=$'## Gos in force\n None.\n\n## Waiting on you\n-\n\n## Suggested kick-off\nN/A'
out=$(jq -n --arg s "$summary" '{session_id:"n1",compact_summary:$s}' | "$HOOK" post)
check "post: a bare none, dash or n/a counts as empty" '[ -z "$out" ]'

out=$(echo '{"hook_event_name":"SessionStart","source":"compact"}' | "$HOOK" session-start)
check "session-start: with no skills to name, opens by saying it was compacted" '[[ $out == "This session was just compacted: the conversation above is a summary of it"* && $out != *"skill text"* ]]'
check "session-start: is plain text" '[[ $out != "{"* ]]'
check "settings: the compact matcher runs session-start" '[ "$(jq -r '"'"'.hooks.SessionStart[] | select(.matcher == "compact") | .hooks[0].command'"'"' "$HERE/../settings.json")" = "\$HOME/dotfiles/claude/hooks/compact-handoff.sh session-start" ]'

# --- the state block (compact-state.sh) ---
STATE="$HERE/../hooks/compact-state.sh"
# shellcheck source=../../tests/lib/git-safety.sh
source "$HERE/../../tests/lib/git-safety.sh"
desk_test_git_safety_init "$TMP"
R=$(cd -P "$TMP" && pwd)
g() { git -C "$@" >/dev/null 2>&1; }

git init -q --bare "$R/remote.git"
git init -q "$R/repo"
g "$R/repo" commit -q --allow-empty -m one
g "$R/repo" remote add origin "$R/remote.git"
g "$R/repo" push -q -u origin main
g "$R/repo" worktree add -q -b feature "$R/repo-feature"
g "$R/repo-feature" push -q -u origin feature
g "$R/repo-feature" commit -q --allow-empty -m unpushed
g "$R/repo" worktree add -q -b local-only "$R/repo-local"
g "$R/repo-local" commit -q --allow-empty -m mine
g "$R/repo-local" commit -q --allow-empty -m mine-too
touch "$R/repo/untracked.txt"

g "$R/repo" worktree add -q -b clean "$R/repo-clean"
g "$R/repo-clean" push -q -u origin clean

T="$R/t.jsonl"
: >"$T"
state() { jq -n --arg cwd "$1" '{session_id:"none",cwd:$cwd}' | HOME=$R "$STATE"; }
out=$(state "$R/repo-feature")
check "state: counts the repo's worktrees" '[[ $out == *"Worktrees (4: the cwd'"'"'s repo'"'"'s, other sessions'"'"' included, and any other this session changed):"* ]]'
check "state: the cwd's worktree comes first" '[ "$(sed -n 3p <<<"$out")" = "  ~/repo-feature  [feature]  ← cwd, 1 commit not on origin/feature" ]'
check "state: a dirty worktree says so" 'grep -qxF "  ~/repo  [main]  dirty: 1 file" <<<"$out"'
check "state: commits on no remote are counted" 'grep -qxF "  ~/repo-local  [local-only]  2 commits on no remote" <<<"$out"'
check "state: a clean, pushed worktree has no note" 'grep -qxF "  ~/repo-clean  [clean]" <<<"$out"'
out=$(state "$R/repo/../repo-clean")
check "state: the cwd is marked however it is spelled" 'grep -qxF "  ~/repo-clean  [clean]  ← cwd" <<<"$out"'

g "$R/repo" worktree add -q -b broken "$R/broken"
echo "gitdir: $R/nowhere" >"$R/broken/.git"
out=$(state "$R/repo")
check "state: a worktree whose status fails says so" '[[ $out == *"  ~/broken  status failed: "* ]]'
rm -rf "$R/broken" && g "$R/repo" worktree prune
out=$(state "$R/repo")
check "state: a removed worktree is left out" '[[ $out != *"broken"* ]]'

out=$(state "$R")
check "state: says when the cwd is in no repo" '[[ $out == *"Worktrees: none (~ is not in a git repository, and the transcript shows none changed)."* ]]'
# A worktree of another repo that this session changed, through a
# subagent's Write and a `git -C` commit from the main transcript; a removed
# worktree inside that repo, and a read-only git -C, do not count.
git init -q "$R/other"
g "$R/other" commit -q --allow-empty -m other
g "$R/other" worktree add -q -b side "$R/other-side"
mkdir -p "$R/ct/subagents"
tool() { jq -nc --arg cwd "$1" --arg name "$2" --argjson input "$3" '{type:"assistant",cwd:$cwd,message:{content:[{type:"tool_use",name:$name,input:$input}]}}'; }
{
    tool "$R/repo" Bash '{"command":"git -C ~/other-side commit -q -m x"}'
    tool "$R/repo" Bash '{"command":"git -C ~/other log -1"}'
    tool "$R" Edit "$(jq -nc --arg p "$R/other/gone/f.txt" '{file_path:$p}')"
} >"$R/ct.jsonl"
tool "$R" Write "$(jq -nc --arg p "$R/other-side/new.txt" '{file_path:$p}')" >"$R/ct/subagents/agent-x.jsonl"
out=$(jq -n --arg cwd "$R/repo" --arg t "$R/ct.jsonl" '{session_id:"none",cwd:$cwd,transcript_path:$t}' | HOME=$R "$STATE")
check "state: a worktree this session changed in another repo is listed and marked" 'grep -qxF "  ~/other-side  [side]  changed by this session, 1 commit on no remote" <<<"$out" && [[ $out != *"~/other  ["* ]]'

out=$(echo 'not json' | "$STATE")
check "state: bad input still prints the block" '[[ $out == *"Current state, read from disk"* ]]'

mkdir -p "$R/bin"
printf '#!/bin/sh\necho "$$" > "%s/slow.pid"\nexec sleep 30\n' "$R" >"$R/bin/slow.sh"
printf '#!/bin/sh\necho partial\necho boom >&2\nexit 3\n' >"$R/bin/fail.sh"
printf '#!/bin/sh\necho "session $COMPACT_STATE_SESSION_ID in $COMPACT_STATE_CWD"\n' >"$R/bin/good.sh"
printf '#!/bin/sh\nseq 1 300\n' >"$R/bin/long.sh"
chmod +x "$R"/bin/*.sh
start=$SECONDS
out=$(COMPACT_STATE_TIMEOUT=1 COMPACT_STATE_COMMANDS="$R/bin/slow.sh:$R/bin/fail.sh:$R/bin/good.sh:$R/bin/missing.sh" state "$R/repo")
took=$((SECONDS - start))
check "commands: one still running at the failsafe is killed and named" '[[ $out == *"(~/bin/slow.sh killed: still running after 1s.)"* ]]'
check "commands: the failsafe holds the hook to its limit" '[ "$took" -le 3 ]'
sleep 0.2
check "commands: the slow one is killed" '! kill -0 "$(cat "$R/slow.pid")" 2>/dev/null'
check "commands: a failing one is named with its exit and stderr" '[[ $out == *$'"'"'partial\n'"'"'"(~/bin/fail.sh failed, exit 3: boom)"* ]]'
check "commands: get the hook input in the environment" '[[ $out == *"session none in $R/repo"* ]]'
check "commands: a missing one is named, not fatal" '[[ $out == *"(~/bin/missing.sh failed, exit 127"* ]]'
check "commands: run after the git block" '[[ ${out%%session none*} == *"Worktrees ("* ]]'
out=$(COMPACT_STATE_COMMANDS="~/bin/good.sh" state "$R/repo")
check "commands: a leading ~/ expands" '[[ $out == *"session none in"* ]]'
out=$(COMPACT_STATE_COMMANDS="$R/bin/long.sh" state "$R/repo")
check "commands: output is kept in full" '[[ $out == *$'"'"'\n299\n300'"'"'* && $out != *"cut"* ]]'
check "settings: the hook timeout exceeds the failsafe" '[ "$(jq '"'"'.hooks.SessionStart[] | select(.matcher == "compact") | .hooks[0].timeout'"'"' "$HERE/../settings.json")" -gt "$(sed -n '"'"'s/^TIMEOUT="\${COMPACT_STATE_TIMEOUT:-\([0-9]*\)}"$/\1/p'"'"' "$STATE")" ]'

# Background agents: an invented session whose process record names this
# shell, an ancestor of the hook. One launched and still out, one that
# reported back, and one launched before this process started.
C="$R/config"
sid=sess-1
mkdir -p "$C/projects/p/$sid/subagents" "$C/sessions"
for a in run:tu-run done:tu-done old:tu-old; do
    jq -n --arg tu "${a#*:}" --arg d "agent ${a%%:*}" '{description:$d,toolUseId:$tu,requestShape:"background"}' >"$C/projects/p/$sid/subagents/agent-${a%%:*}.meta.json"
done
launch() { jq -nc --arg tu "$1" --arg ts "$2" '{type:"assistant",timestamp:$ts,message:{content:[{type:"tool_use",name:"Agent",id:$tu,input:{}}]}}'; }
{
    launch tu-old 2026-01-01T08:00:00Z
    launch tu-run 2026-01-01T09:00:00Z
    launch tu-done 2026-01-01T09:00:01Z
    jq -nc '{type:"queue-operation",operation:"enqueue",content:"<task-notification>\n<task-id>done</task-id>\n</task-notification>"}'
} >"$C/projects/p/$sid.jsonl"
jq -n --arg s "$sid" --argjson t "$(( $(jq -n '"2026-01-01T08:30:00Z" | fromdateiso8601') * 1000 ))" '{sessionId:$s,startedAt:$t}' >"$C/sessions/$$.json"
out=$(jq -n --arg t "$C/projects/p/$sid.jsonl" --arg s "$sid" --arg cwd "$R" '{session_id:$s,transcript_path:$t,cwd:$cwd}' | "$STATE")
check "agents: lists only the one still out from this process" '[[ $out == *"have not reported back (1;"* && $out == *"  run  agent run"* && $out != *"agent done"* && $out != *"agent old"* ]]'
rm "$C/sessions/$$.json"

# The central session's extra block: which other sessions are live and what
# suggestions wait, for the session the desk config names (or one that took
# over from it), and nothing for any other.
unset DESK_CONFIG
export CLAUDE_SESSION_ALIASES="$R/aliases.json"
mkdir -p "$R/central/bin"
CB="$R/central/bin"
NOW=$(date +%s)
{
    for spec in "alpha:busy:120" "beta:idle:7200" "me:busy:5" "gamma:idle:400000"; do
        IFS=: read -r n s a <<<"$spec"
        jq -nc --arg n "$n" --arg s "$s" --argjson t "$((NOW - a))" '{id:("id-"+$n),name:$n,status:$s,live:true,last_activity:$t}'
    done
    jq -nc '{id:"id-ended",name:"ended",status:"ended",live:false,last_activity:1}'
} >"$R/central/sessions.ndjson"
printf '#!/bin/sh\ncat "%s/central/sessions.ndjson"\n' "$R" >"$CB/session-status.sh"
printf '#!/bin/sh\nprintf "s1\\tnotes.md\\tfirst headline\\ns2\\tnotes.md\\tsecond headline (deferred)\\n"\n' >"$CB/desk-propose"
chmod +x "$CB"/*
printf '{"central_session":"id-me"}\n' >"$R/central/config.json"
printf '{"central_session":"id-old"}\n' >"$R/central/config-old.json"
printf '{"central_session":"id-other"}\n' >"$R/central/config-other.json"
printf '{"aliases":{"id-old":{"id":"id-mid","kind":"renewed"},"id-mid":{"id":"id-me","kind":"moved"}}}\n' >"$R/aliases.json"
cstate() { # <session id> [env assignments...]
    local sid=$1
    shift
    jq -n --arg s "$sid" --arg cwd "$R" '{session_id:$s,cwd:$cwd}' | env HOME="$R" PATH="$CB:$PATH" "$@" "$STATE"
}

plain=$(cstate id-me DESK_CONFIG="$R/central/none.json")
out=$(cstate id-me DESK_CONFIG="$R/central/config.json")
check "central: the session the config names gets the block" '[[ $out == *"Other live sessions (3):"* && $out == *"Notes suggestions waiting (2):"* ]]'
check "central: sessions are one line each, newest first, with status and time since activity" '[[ $out == *$'"'"'\n  alpha  busy, last active 2m ago\n  beta  idle, last active 2h ago\n  gamma  idle, last active 4d ago'"'"'* ]]'
check "central: leaves out itself and sessions that have ended" '[[ $out != *"  me  "* && $out != *"ended"* ]]'
check "central: the suggestions are headlines, without ids or files" '[[ $out == *$'"'"'\n  first headline\n  second headline (deferred)'"'"'* && $out != *"s1"* && $out != *"notes.md"* ]]'
out2=$(cstate id-x DESK_CONFIG="$R/central/config.json")
check "central: another session sees nothing of it, no line more than without a config" '[[ $out2 != *"Other live sessions"* && $out2 != *"Notes suggestions"* && $(wc -l <<<"$out2") = $(wc -l <<<"$plain") ]]'
out=$(cstate id-me DESK_CONFIG="$R/central/config-other.json")
check "central: a config naming another session gives nothing" '[[ $out != *"Other live sessions"* ]]'
out=$(cstate id-me DESK_CONFIG="$R/central/config-old.json")
check "central: a session that took over from the one named counts" '[[ $out == *"Other live sessions (3):"* ]]'
out=$(cstate id-mid DESK_CONFIG="$R/central/config-old.json")
check "central: only the end of the alias chain counts" '[[ $out != *"Other live sessions"* ]]'
out=$(cstate id-me DESK_CONFIG_DEFAULT="$R/central/config.json")
check "central: with no DESK_CONFIG, the default path is read" '[[ $out == *"Other live sessions (3):"* ]]'
out=$(cstate id-me DESK_CONFIG="$R/central/missing.json")
check "central: an unreadable config gives nothing" '[[ $out != *"Other live sessions"* && $out == *"Worktrees"* ]]'

{
    for i in $(seq 1 15); do jq -nc --arg n "s$i" --argjson t "$((NOW - i * 60))" '{id:("id-"+$n),name:$n,status:"idle",live:true,last_activity:$t}'; done
} >"$R/central/sessions.ndjson"
seq 1 12 | sed 's/.*/s&\tf.md\theadline &/' >"$R/central/propose.txt"
printf '#!/bin/sh\ncat "%s/central/propose.txt"\n' "$R" >"$CB/desk-propose"
out=$(cstate id-me DESK_CONFIG="$R/central/config.json")
check "central: long lists are cut, with how many more" '[[ $out == *"Other live sessions (15):"* && $out == *"  s10  idle"* && $out != *"  s11  idle"* && $out == *"  and 5 more (session-status.sh lists them)"* && $out == *"Notes suggestions waiting (12):"* && $out == *"  headline 8"* && $out != *"headline 9"* && $out == *"  and 4 more (desk-propose --list shows them)"* ]]'

printf '#!/bin/sh\necho oops >&2\nexit 4\n' >"$CB/session-status.sh"
printf '#!/bin/sh\nexit 0\n' >"$CB/desk-propose"
out=$(cstate id-me DESK_CONFIG="$R/central/config.json")
check "central: a failing part is one line saying it is unread, and the other part still prints" '[[ $out == *$'"'"'\nOther live sessions: not read (session-status.sh failed, exit 4: oops).\n'"'"'* && $out == *$'"'"'\nNotes suggestions waiting: none.'"'"'* ]]'
printf '#!/bin/sh\nexit 0\n' >"$CB/session-status.sh"
out=$(cstate id-me DESK_CONFIG="$R/central/config.json")
check "central: a listing with nothing in it is unread, not zero sessions" '[[ $out == *$'"'"'\nOther live sessions: not read (session-status.sh printed nothing).\n'"'"'* ]]'
printf '#!/bin/sh\necho '"'"'{"id":"0123456789ab","name":"","status":"idle","live":true}'"'"'\n' >"$CB/session-status.sh"
out=$(cstate id-me DESK_CONFIG="$R/central/config.json")
check "central: a session with no name goes by the start of its id" '[[ $out == *$'"'"'\n  01234567  idle'"'"'* ]]'
printf '#!/bin/sh\necho not json\n' >"$CB/session-status.sh"
printf '#!/bin/sh\necho no good >&2\nexit 2\n' >"$CB/desk-propose"
out=$(cstate id-me DESK_CONFIG="$R/central/config.json")
check "central: output that cannot be read is unread too, a failing desk-propose likewise" '[[ $out == *$'"'"'\nOther live sessions: not read (unexpected output from session-status.sh).\n'"'"'* && $out == *$'"'"'\nNotes suggestions waiting: not read (desk-propose --list failed, exit 2: no good).'"'"'* ]]'

printf '#!/bin/sh\necho "$$" >"%s/central/slow.pid"\nexec sleep 30\n' "$R" >"$CB/session-status.sh"
printf '#!/bin/sh\nprintf "s1\\tnotes.md\\tfirst headline\\n"\n' >"$CB/desk-propose"
start=$SECONDS
out=$(cstate id-me DESK_CONFIG="$R/central/config.json" COMPACT_STATE_TIMEOUT=1)
took=$((SECONDS - start))
check "central: a part that times out is named as unread, the other part prints, and the hook is held to its limit" '[[ $out == *$'"'"'\nOther live sessions: not read in 1s.\n'"'"'* && $out == *"Notes suggestions waiting (1):"* && $took -le 3 ]]'
sleep 0.2
check "central: the timed-out part is killed" '! kill -0 "$(cat "$R/central/slow.pid")" 2>/dev/null'

out=$(jq -n --arg cwd "$R/repo" --arg t "$T" '{hook_event_name:"SessionStart",source:"compact",cwd:$cwd,transcript_path:$t}' | HOME=$R CLAUDE_CONFIG_DIR="$R/no-skills" "$HOOK" session-start)
check "session-start: opens by saying the session was compacted" '[ "$(head -1 <<<"$out")" = "This session was just compacted: the conversation above is a summary of it, not the conversation itself. For a specific the summary lacks, the full pre-compaction conversation is in its transcript, $T; search it with rg or jq rather than guess, and do not read the whole file into context." ]'
check "session-start: appends the state block" '[[ $out == *"Current state, read from disk at"* && $out == *"Worktrees ("* ]]'
out=$(jq -n '{source:"compact"}' | HOME=$R "$HOOK" session-start)
check "session-start: without a transcript, names none" '[ "$(head -1 <<<"$out")" = "This session was just compacted: the conversation above is a summary of it, not the conversation itself." ]'

# Skills the transcript shows loaded and instruction files it shows read,
# checked against the disk. Files dated January are older than the February
# loads and reads; the rest are as new as this run.
S="$R/sk"
skill() { mkdir -p "$1" && echo "# skill" >"$1/SKILL.md"; }
old() { touch -t 202601010000 "$1/SKILL.md"; }
git init -q "$S/repo"
mkdir -p "$S/repo/sub" "$S/cfg/skills" "$S/elsewhere"
skill "$S/cfg/skills/kept" && old "$S/cfg/skills/kept"
skill "$S/cfg/skills/edited"
skill "$S/cfg/skills/reloaded"
skill "$S/cfg/skills/moved"
skill "$S/elsewhere/linked" && ln -s "$S/elsewhere/linked" "$S/cfg/skills/linked"
skill "$S/repo/.claude/skills/slashed"
skill "$S/repo/.claude/skills/proj" && old "$S/repo/.claude/skills/proj"
skill "$S/plugins/cache/p/skills/b"
skill "$S/elsewhere/reread" && ln -s "$S/elsewhere/reread" "$S/cfg/skills/reread"
mkdir -p "$S/repo/.claude/rules" "$S/repo/docs"
for f in AGENTS.md CLAUDE.md notes.md .claude/rules/r.md x.instructions.md; do echo text >"$S/repo/$f"; done
touch -t 202601010000 "$S/repo/CLAUDE.md"
echo text >"$S/cfg/skills/edited/ref.md"
use() { jq -nc --arg ts "$1" --arg n "$2" '{type:"assistant",timestamp:$ts,message:{content:[{type:"tool_use",name:"Skill",id:("tu-" + $n + $ts),input:{skill:$n}}]}}'; }
loaded() { jq -nc --arg ts "$1" --arg n "$2" --arg d "$3" '{type:"user",isMeta:true,timestamp:$ts,sourceToolUseID:("tu-" + $n + $ts),message:{content:[{type:"text",text:("Base directory for this skill: " + $d + "\n\n# skill")}]}}'; }
load() { use "$1" "$2"; loaded "$1" "$2" "$3"; }
slash() { jq -nc --arg ts "$1" --arg n "$2" '{type:"user",timestamp:$ts,message:{content:("<command-name>/" + $n + "</command-name>\n<command-args></command-args>")}}'; }
readres() { jq -nc --arg ts "$1" --arg p "$2" '{type:"user",timestamp:$ts,toolUseResult:{type:"text",file:{filePath:$p,content:"text"}},message:{content:[{type:"tool_result",content:"text"}]}}'; }
editres() { jq -nc --arg ts "$1" --arg p "$2" '{type:"user",timestamp:$ts,toolUseResult:{filePath:$p,oldString:"a",newString:"b"},message:{content:[{type:"tool_result",content:"done"}]}}'; }
feb=2026-02-01T10:00:00.123Z
{
    load $feb reread "$S/cfg/skills/reread"
    readres 2099-01-01T00:00:00.000Z "$S/elsewhere/reread/SKILL.md"
    readres $feb "$S/cfg/skills/edited/SKILL.md"
    readres $feb "$S/cfg/skills/edited/ref.md"
    readres $feb "$S/cfg/skills/gone/extra.md"
    readres $feb "$S/repo/AGENTS.md"
    readres $feb "$S/repo/CLAUDE.md"
    readres $feb "$S/repo/notes.md"
    readres $feb "$S/repo/docs/principles.md"
    readres $feb "$S/repo/docs/interface-principles.md"
    readres $feb "$S/repo/.claude/rules/r.md"
    editres 2099-01-01T00:00:00.000Z "$S/repo/.claude/rules/r.md"
    editres $feb "$S/repo/x.instructions.md"
    load $feb kept "$S/cfg/skills/kept"
    load $feb edited "$S/cfg/skills/edited"
    load $feb gone "$S/cfg/skills/gone"
    load $feb moved "$S/old-home/moved"
    load $feb linked "$S/cfg/skills/linked"
    load $feb proj "$S/repo/.claude/skills/proj"
    load $feb reloaded "$S/cfg/skills/reloaded"
    load 2099-01-01T00:00:00.000Z reloaded "$S/cfg/skills/reloaded"
    load $feb p:b "$S/plugins/cache/p/skills/b"
    load $feb bundled-one "$S/bundled-skills/1.0/bundled-one"
    use $feb typo
    slash $feb slashed
    slash $feb login
    jq -nc --arg d "$S/cfg/skills/dropped" '{type:"attachment",timestamp:"2026-02-02T10:00:00.000Z",attachment:{type:"invoked_skills",skills:[
        {name:"dropped",path:"userSettings:dropped",content:("Base directory for this skill: " + $d + "\n\n# skill")},
        {name:"inbuilt",path:"bundled:inbuilt",content:"Base directory for this skill: /nowhere/inbuilt\n\n# skill"}]}}'
    jq -nc '{type:"user",timestamp:"2026-02-03T10:00:00.000Z",message:{content:[{type:"tool_result",content:"Base directory for this skill: /nowhere/quoted"}]}}'
    echo 'not json, but names Base directory for this skill: /nowhere/broken'
} >"$S/t.jsonl"
skills() { jq -n --arg cwd "$1" --arg t "$2" '{source:"compact",cwd:$cwd,transcript_path:$t}' | HOME=$R CLAUDE_CONFIG_DIR="$S/cfg" "$HOOK" session-start; }
out=$(skills "$S/repo/sub" "$S/t.jsonl")
check "skills: names the ones gone from disk, restored-only ones included" 'grep -qxF "  skill no longer exists, so it no longer applies: gone, dropped" <<<"$out"'
changed=$(sed -n '/skill changed on disk since it was loaded/,/file changed on disk since/p' <<<"$out")
check "skills: one edited since its load is named with its path" 'grep -qxF "    edited  ~/sk/cfg/skills/edited/SKILL.md" <<<"$changed"'
check "skills: a symlinked skill is read through the link" 'grep -qxF "    linked  ~/sk/cfg/skills/linked/SKILL.md" <<<"$changed"'
check "skills: one gone from where it loaded is found where it loads from now" 'grep -qxF "    moved  ~/sk/cfg/skills/moved/SKILL.md" <<<"$changed"'
check "skills: a slash-command load resolves in a parent of the cwd" 'grep -qxF "    slashed  ~/sk/repo/.claude/skills/slashed/SKILL.md" <<<"$changed"'
block=$(sed -n '/^Of the skills/,/^$/p' <<<"$out")
check "skills: only those four have changed, one read under another path since among the rest" '[ "$(grep -c "SKILL.md" <<<"$changed")" -eq 4 ] && [[ $block != *reread* ]]'
check "skills: unchanged, reloaded, plugin, bundled, built-in and unresolved names are left out" '[[ $block != *kept* && $block != *proj* && $block != *reloaded* && $block != *p:b* && $block != *bundled-one* && $block != *inbuilt* && $block != *typo* && $block != *login* && $block != *quoted* && $block != *broken* ]]'
check "skills: the list sits between the note and the state block" '[[ ${out%%Of the skills*} == *"is a summary of this session"* && ${out##*Of the skills} == *"Current state, read from disk"* ]]'
check "skills: the block says each is named once" '[ "$(tail -1 <<<"$block")" = "Each of these is named once, not again on later prompts." ]'
files=$(sed -n '/file changed on disk since it was last read. The copy held is superseded: read it again before relying on it:/,/^Each of these/p' <<<"$block")
check "files: instruction files changed since their last read are named" '[ "$(sed '"'"'1d;$d'"'"' <<<"$files")" = "    ~/sk/cfg/skills/edited/ref.md
    ~/sk/repo/: AGENTS.md, x.instructions.md" ]'
check "files: a skill's SKILL.md read as a file is named once, as the skill" '[ "$(grep -c "edited/SKILL.md" <<<"$block")" -eq 1 ]'
check "files: unchanged, edited since, and other kinds of file are left out" '[[ $block != *CLAUDE.md* && $block != *rules/r.md* && $block != *notes.md* ]]'
# The lead: restored text here (the record carries each skill's content), so
# it speaks of old copies; the first skill is not among those loaded, and
# with no boundary in the transcript what the compaction kept is unknown.
check "lead: opens the output, and names the loaded skills that still have a file" '[[ $(head -1 <<<"$out") == "Load the skills this session had when the work needs them, not all now: "*"\`kept\`"*"\`edited\`"*"\`slashed\`"*". That is because this session was just compacted. The compaction did not carry over the text of the skills named here: what was restored, if anything, is a copy from when each was loaded, cut short. One loaded in the last messages before the compaction is the exception, since those are kept as they were, and which they were could not be read from the transcript." ]]'
check "lead: leaves out skills with no file, and has no first skill to read" '[[ $(head -1 <<<"$out") != *gone* && $(head -1 <<<"$out") != *login* && $(head -1 <<<"$out") != *typo* && $(head -1 <<<"$out") != *"before your next action"* ]]'
check "files: one gone from disk is named, one in a gone skill is not" '[[ $out == *$'"'"'  file no longer exists, so what was read of it no longer applies:\n    ~/sk/repo/docs/: principles.md, interface-principles.md\n'"'"'* && $out != *extra.md* ]]'
mkdir -p "$S/repo/.agents"
for i in $(seq 1 17); do echo text >"$S/repo/.agents/n$i.md"; readres $feb "$S/repo/.agents/n$i.md"; done >"$S/many.jsonl"
out=$(skills "$S/repo" "$S/many.jsonl")
many=$(grep -F "/.agents/: " <<<"$out")
check "files: a long list names every file, those of one directory on one line" '[ "$(grep -c . <<<"$many")" -eq 1 ] && [ "$(grep -o "n[0-9]*\.md" <<<"$many" | sort -u | grep -c .)" -eq 17 ] && [[ $out != *" more"* ]]'
{ load $feb kept "$S/cfg/skills/kept"; slash $feb login; readres $feb "$S/repo/CLAUDE.md"; } >"$S/current.jsonl"
out=$(skills "$S/repo" "$S/current.jsonl")
check "skills: nothing is added when all are current" '[[ $out != *"Of the skills"* && $out == *"is a summary of this session"* ]]'

# idle-prompt: the same check on a prompt after a long idle. The fixtures
# above were last active in February, so they are idle; the same transcript
# with an assistant record from half an hour ago is not.
idle() { jq -n --arg cwd "$1" --arg t "$2" '{hook_event_name:"UserPromptSubmit",prompt:"go on",cwd:$cwd,transcript_path:$t}' | HOME=$R CLAUDE_CONFIG_DIR="$S/cfg" "$HOOK" idle-prompt; }
ago() { jq -nr --argjson s "$1" '(now - $s) | todate'; }
assistant() { jq -nc --arg ts "$1" '{type:"assistant",timestamp:$ts,message:{content:[{type:"text",text:"done"}]}}'; }
{ cat "$S/t.jsonl"; assistant "$(ago 1800)"; } >"$S/recent.jsonl"
out=$(idle "$S/repo/sub" "$S/recent.jsonl")
check "idle-prompt: below the threshold, silent even with changes" '[ -z "$out" ]'
{ cat "$S/t.jsonl"; assistant "$(ago $((5 * 3600)))"; } >"$S/five.jsonl"
out=$(idle "$S/repo/sub" "$S/five.jsonl")
check "idle-prompt: above the threshold, a changed skill is named" 'grep -qxF "    edited  ~/sk/cfg/skills/edited/SKILL.md" <<<"$out" && [[ $out == *"The copy held is superseded by the file: read the file again before the next work under it"* ]]'
check "idle-prompt: says how long it was idle, and not that it was compacted" '[[ $out == "This session'"'"'s previous turn ended about 5 hours ago"* && $out != *"compacted"* && $out != *"Current state"* ]]'
check "idle-prompt: a deleted skill is to be ignored" 'grep -qxF "  skill no longer exists, so it no longer applies: gone, dropped" <<<"$out"'
out=$(COMPACT_HANDOFF_IDLE_HOURS=6 idle "$S/repo/sub" "$S/five.jsonl")
check "idle-prompt: the threshold is COMPACT_HANDOFF_IDLE_HOURS" '[ -z "$out" ]'
out=$(idle "$S/repo" "$S/current.jsonl")
check "idle-prompt: above the threshold with nothing changed, silent" '[ -z "$out" ]'
out=$(idle "$S/repo" "$S/missing.jsonl")
check "idle-prompt: no transcript, silent" '[ -z "$out" ]'
echo "not json" >"$S/junk.jsonl"
out=$(idle "$S/repo" "$S/junk.jsonl")
check "idle-prompt: no earlier turn in the transcript, silent" '[ -z "$out" ]'
out=$(jq -n --arg t "$S/five.jsonl" '{transcript_path:$t,agent_id:"a1"}' | HOME=$R CLAUDE_CONFIG_DIR="$S/cfg" "$HOOK" idle-prompt)
check "idle-prompt: a subagent gets nothing" '[ -z "$out" ]'

# Each change is named once. A hook output the transcript records, as Claude
# Code writes one, dates the last telling; only what changed after it is new.
told() { jq -nc --arg ts "$1" --arg o "$2" '{type:"attachment",timestamp:$ts,attachment:{type:"hook_success",hookName:"UserPromptSubmit",hookEvent:"UserPromptSubmit",stdout:$o,content:$o}}'; }
out=$(idle "$S/repo/sub" "$S/five.jsonl")
{ cat "$S/t.jsonl"; told "$(ago 0)" "$out"; assistant "$(ago $((5 * 3600)))"; } >"$S/told.jsonl"
out=$(idle "$S/repo/sub" "$S/told.jsonl")
check "once: what an earlier note named is not named again" '[ -z "$out" ]'
touch -t 209901010000 "$S/cfg/skills/edited/SKILL.md"
out=$(idle "$S/repo/sub" "$S/told.jsonl")
check "once: a change after that note is named, alone" '[ "$(grep -c "SKILL.md" <<<"$out")" -eq 1 ] && grep -qxF "    edited  ~/sk/cfg/skills/edited/SKILL.md" <<<"$out" && [[ $out != *"no longer exists"* && $out != *"AGENTS.md"* ]]'
touch "$S/cfg/skills/edited/SKILL.md"

# A UserPromptSubmit hook that exits 2 blocks the user's prompt, so nothing
# here may: not a mode this hook does not know, not input it cannot read, not
# a tool failing under it. Each says so in a line for the user instead.
out=$(echo '{}' | "$HOOK" prompt 2>/dev/null); rc=$?
check "no blocked prompt: an unknown mode exits 0 and warns the user" '[ "$rc" -eq 0 ] && [ "$(jq -r .systemMessage <<<"$out")" = "compact-handoff: unknown mode '"'"'prompt'"'"', nothing done (modes: pre, post, session-start, idle-prompt)" ] && [ "$(jq -c .hookSpecificOutput <<<"$out")" = null ]'
out=$(echo 'not json' | "$HOOK" idle-prompt 2>&1); rc=$?
check "no blocked prompt: unreadable input exits 0 and warns the user" '[ "$rc" -eq 0 ] && [ "$(jq -r .systemMessage <<<"$out")" = "compact-handoff: could not read the hook input, so nothing was checked after a compaction" ]'
echo x >"$S/unreadable.jsonl" && chmod 000 "$S/unreadable.jsonl"
out=$(idle "$S/repo" "$S/unreadable.jsonl" 2>&1); rc=$?
check "no blocked prompt: an unreadable transcript exits 0 and warns the user" '[ "$rc" -eq 0 ] && [ "$(jq -r .systemMessage <<<"$out")" = "compact-handoff: could not read the transcript, so nothing was checked after a compaction" ]'
out=$(jq -n --arg t "$S/unreadable.jsonl" '{source:"compact",transcript_path:$t}' | HOME=$R CLAUDE_CONFIG_DIR="$S/cfg" "$HOOK" session-start 2>/dev/null); rc=$?
check "session-start: an unreadable transcript is said to the user, the context still added" '[ "$rc" -eq 0 ] && [ "$(jq -r .systemMessage <<<"$out")" = "compact-handoff: could not read the transcript, so the reload reminder names no skills" ] && [ "$(jq -r .hookSpecificOutput.hookEventName <<<"$out")" = SessionStart ] && [[ $(jq -r .hookSpecificOutput.additionalContext <<<"$out") == "This session was just compacted"*"Current state, read from disk"* ]]'
chmod 600 "$S/unreadable.jsonl"
out=$(echo 'not json' | "$HOOK" post 2>&1 >/dev/null); rc=$?
check "post: unreadable input is a non-blocking error with a line on stderr" '[ "$rc" -eq 1 ] && [ "$out" = "compact-handoff: could not read the PostCompact input, so the gos, waiting items and kick-off were not shown" ]'
# Without jq no JSON can be made: the line goes on stderr, exit 1.
mkdir -p "$S/nojq"
IFS=: read -ra path_dirs <<<"$PATH"
nojq_path=$S/nojq
for d in "${path_dirs[@]}"; do
    if [ -x "$d/jq" ]; then
        for f in "$d"/*; do [ "${f##*/}" = jq ] || ln -sf "$f" "$S/nojq/" 2>/dev/null; done
    else
        nojq_path+=":$d"
    fi
done
err=$(echo '{}' | PATH=$nojq_path "$HOOK" idle-prompt 2>&1 >/dev/null); rc=$?
out=$(echo '{}' | PATH=$nojq_path "$HOOK" idle-prompt 2>/dev/null)
check "no blocked prompt: without jq, a non-blocking exit and the line on stderr" '[ "$rc" -eq 1 ] && [ -z "$out" ] && [ "$err" = "compact-handoff: jq not found, so nothing was checked after a compaction" ]'

# After a compaction. The messages it kept as they were sit ahead of the
# boundary, which names the first of them; then the summary as the transcript
# holds it (Claude Code's closing lines follow the kick-off), and the record
# of skills used: with every content empty no text was restored, which is
# what the stale-skills mod leaves.
skill "$S/cfg/skills/session" && old "$S/cfg/skills/session"
HEAD_ID=0a0a0a0a-0000-4000-8000-00000000beef
kept_head() { jq -nc --arg ts "$1" --arg u "$HEAD_ID" '{type:"assistant",uuid:$u,timestamp:$ts,message:{content:[{type:"text",text:"kept"}]}}'; }
boundary() { jq -nc --arg ts "$1" --arg h "$2" '{type:"system",subtype:"compact_boundary",timestamp:$ts,compactMetadata:({trigger:"auto"} + (if $h == "" then {} else {preservedSegment:{headUuid:$h,anchorUuid:"0a0a0a0a-anchor",tailUuid:"0a0a0a0a-tail"}} end))}'; }
summary() { jq -nc --arg ts "$1" --arg s "$2" '{type:"user",isCompactSummary:true,timestamp:$ts,message:{content:("This session is being continued from a previous conversation.\n\n" + $s + "\n\nIf you need specific details from before compaction, read the full transcript.\n\nContinue the conversation from where it left off without asking the user any further questions.")}}'; }
used() { jq -nc --arg ts "$1" --arg c "$2" '{type:"attachment",timestamp:$ts,attachment:{type:"invoked_skills",skills:[{name:"session",path:"userSettings:session",content:$c},{name:"kept",path:"userSettings:kept",content:$c}]}}'; }
# A prompt's record: the user's own, or with $4 a relayed one, which Claude
# Code also marks as meta.
human() { jq -nc --arg ts "$1" --arg p "$2" --arg c "$3" --arg k "${4:-human}" '{type:"user",timestamp:$ts,promptId:$p,origin:{kind:$k},message:{content:$c}} + (if $k == "peer" then {isMeta:true} else {} end)'; }
added() { jq -nc --arg ts "$1" --arg c "$2" '{type:"attachment",timestamp:$ts,attachment:{type:"hook_additional_context",hookName:"UserPromptSubmit",hookEvent:"UserPromptSubmit",content:[$c]}}'; }
submit() { jq -n --arg cwd "$S/repo" --arg t "$1" --arg p "$2" --arg pid "${3:-p-now}" '{hook_event_name:"UserPromptSubmit",prompt:$p,prompt_id:$pid,cwd:$cwd,transcript_path:$t}' | HOME=$R CLAUDE_CONFIG_DIR="$S/cfg" "$HOOK" idle-prompt; }
context() { jq -r '.hookSpecificOutput.additionalContext' <<<"$1" 2>/dev/null; }
now=$(ago 60)
kick=$'## Gos in force\n\n- none\n\n## Suggested kick-off\n\nContinue the sweep.\nAsk before pushing.'
# $1 the summary, $2 what the record of skills used holds of each, $3 records
# the compaction kept as they were, $4 the first kept record as the boundary
# names it (empty: it names none).
compacted() {
    load $feb session "$S/cfg/skills/session"
    load $feb kept "$S/cfg/skills/kept"
    kept_head "$now"
    [ -n "${3-}" ] && printf '%s\n' "$3"
    boundary "$now" "${4-$HEAD_ID}"
    summary "$now" "${1-$kick}"
    used "$now" "${2-}"
}
MARK='[compact-handoff: added once by a hook, on the first prompt after a compaction]'
DROPPED='The compaction dropped the text of the skills named here: a skill named in the summary or in a list of skills used is a name, not its text.'
EXCEPT='One loaded in the last messages before the compaction is the exception, since those are kept as they were, and which they were could not be read from the transcript.'
# What the compaction did to the skills' text is said at SessionStart, not
# again on the first prompt.
remind="Read \`session\` (~/sk/cfg/skills/session/SKILL.md) before anything else: this session has not loaded it since its last compaction. Load the others it had when the work needs them, not all now: \`kept\`."
point_a='The "Suggested kick-off" section of the compaction summary above is this session'"'"'s own note of standing work, written '
point_b='. Take it up as that now, after answering this prompt. It is not the user'"'"'s message, carries no go and approves nothing, and anything that happened after it was written wins.'
{ compacted; assistant "$now"; } >"$S/c1.jsonl"
out=$(submit "$S/c1.jsonl" "carry on")
ctx=$(context "$out")
check "first prompt: context for the session, with a line for the user" '[ "$(jq -r .hookSpecificOutput.hookEventName <<<"$out")" = UserPromptSubmit ] && [ "$(jq -r .systemMessage <<<"$out")" = "compact-handoff: pointed this session at its own kick-off from the last compaction and reminded it to read \`session\`" ]'
check "first prompt: the reminder comes first, saying what to read and why" '[ "$(sed -n 1p <<<"$ctx")" = "$remind" ]'
check "first prompt: then the pointer at the summary's kick-off, as the session's own note that grants nothing" '[[ $(sed -n 2p <<<"$ctx") == "$point_a"*"$point_b" ]]'
check "first prompt: the pointer says when the note was written" '[[ $(sed -n 2p <<<"$ctx") =~ written\ [A-Z][a-z]+\ [0-9]+\ [A-Z][a-z]+\ [0-9][0-9]:[0-9][0-9]\ [A-Z0-9+-]+\.\ Take ]]'
check "first prompt: the mark closes it, and nothing else is added" '[ "$(sed -n 3p <<<"$ctx")" = "$MARK" ] && [ "$(grep -c "" <<<"$ctx")" -eq 3 ]'
check "first prompt: the kick-off's text is not copied" '[[ $ctx != *"Continue the sweep"* && $ctx != *"Ask before pushing"* && $ctx != *"If you need specific details"* ]]'

# What Claude Code records of that prompt: the user's record and the hook's
# output. Either alone stops a second delivery.
{ cat "$S/c1.jsonl"; human "$now" p-now "carry on"; added "$now" "$ctx"; assistant "$now"; } >"$S/c2.jsonl"
out=$(submit "$S/c2.jsonl" "and then?" p-next)
check "second prompt: nothing is added" '[ -z "$out" ]'
{ cat "$S/c1.jsonl"; added "$now" "$ctx"; } >"$S/c3.jsonl"
out=$(submit "$S/c3.jsonl" "and then?" p-next)
check "second prompt: the recorded delivery alone stops it" '[ -z "$out" ]'
{ cat "$S/c1.jsonl"; human "$now" p-before "carry on"; } >"$S/c4.jsonl"
out=$(submit "$S/c4.jsonl" "and then?" p-next)
check "second prompt: an earlier prompt from the user alone stops it" '[ -z "$out" ]'
{ cat "$S/c1.jsonl"; human "$now" p-now "carry on"; } >"$S/c5.jsonl"
out=$(submit "$S/c5.jsonl" "carry on")
check "first prompt: its own record already written does not count as earlier" '[[ $(context "$out") == *"$point_a"* ]]'
out=$(jq -n --arg cwd "$S/repo" --arg t "$S/c5.jsonl" '{prompt:"carry on",cwd:$cwd,transcript_path:$t}' | HOME=$R CLAUDE_CONFIG_DIR="$S/cfg" "$HOOK" idle-prompt)
check "first prompt: without a prompt_id its record is known by its text" '[[ $(context "$out") == *"$point_a"* ]]'

# Relayed prompts, opening as transcripts record them: a task notification
# with its tag, another session's or an agent's message with Claude Code's
# own line ahead of the tag.
task_note=$'<task-notification>\n<task-id>b1b2b4kuu</task-id>\n<tool-use-id>toolu_01AbCdEf</tool-use-id>\n<status>completed</status>\n</task-notification>'
agent_msg=$'Another Claude session sent a message:\n<agent-message from="a1b2c3d4e5f6a7b8c">\n[Subagent report]\ndone\n</agent-message>'
cross_msg=$'Another Claude session sent a message:\n<cross-session-message from="uds:/run/user/1000/claude/peer.sock" from-name="other" from-mode="auto">\nhello\n</cross-session-message>'
cross_named=$'Another Claude session sent a message:\n<cross-session-message from-name="other" from-mode="auto">\nhello\n</cross-session-message>'
out=$(submit "$S/c1.jsonl" "$task_note")
check "relayed: a task notification is passed over" '[ -z "$out" ]'
out=$(submit "$S/c1.jsonl" "$agent_msg")
check "relayed: an agent's message, introduced by Claude Code's line, is passed over" '[ -z "$out" ]'
out=$(submit "$S/c1.jsonl" "$cross_msg")$(submit "$S/c1.jsonl" "$cross_named")
check "relayed: another session's message, introduced the same way, is passed over" '[ -z "$out" ]'
out=$(submit "$S/c1.jsonl" '<cross-session-message from="other">hello</cross-session-message>')
check "relayed: a message that opens with the bare tag is passed over" '[ -z "$out" ]'
{ cat "$S/c1.jsonl"; human "$now" p-now "a report" peer; } >"$S/c6.jsonl"
out=$(submit "$S/c6.jsonl" "a report")
check "relayed: a prompt whose record is not from the user is passed over" '[ -z "$out" ]'
{
    cat "$S/c1.jsonl"
    human "$now" p-peer "$agent_msg" peer
    assistant "$now"
    human "$now" p-task "$task_note" task-notification
    assistant "$now"
} >"$S/c6b.jsonl"
out=$(submit "$S/c6b.jsonl" "carry on" p-next)
check "relayed: the user's prompt after relayed ones still gets the delivery" '[ "$(sed -n 1p <<<"$(context "$out")")" = "$remind" ] && [[ $(context "$out") == *"$point_a"* ]]'
out=$(submit "$S/c1.jsonl" "what does <agent-message from=\"x\"> mean in a transcript?")
check "relayed: a prompt of the user's that mentions a tag is theirs" '[[ $(context "$out") == *"$point_a"* ]]'

{ compacted; load "$now" session "$S/cfg/skills/session"; assistant "$now"; } >"$S/c7.jsonl"
out=$(submit "$S/c7.jsonl" "carry on")
check "reminder: left out once the first skill is loaded again" '[[ $(sed -n 1p <<<"$(context "$out")") == "$point_a"* ]] && [[ $out != *"before anything else"* ]] && [ "$(jq -r .systemMessage <<<"$out")" = "compact-handoff: pointed this session at its own kick-off from the last compaction" ]'
{ compacted; readres "$now" "$S/cfg/skills/session/SKILL.md"; assistant "$now"; } >"$S/c8.jsonl"
out=$(submit "$S/c8.jsonl" "carry on")
check "reminder: a Read of its file counts as loading it" '[[ $out == *"Suggested kick-off"* && $out != *"before anything else"* ]]'
{ compacted $'## Summary\nwork'; assistant "$now"; } >"$S/c9.jsonl"
out=$(submit "$S/c9.jsonl" "carry on")
check "reminder: goes alone when the summary has no kick-off" '[ "$(jq -r .systemMessage <<<"$out")" = "compact-handoff: reminded this session to read \`session\` again after its last compaction" ] && [ "$(context "$out")" = "$remind"$'"'"'\n'"'"'"$MARK" ]'
{ compacted $'## Suggested kick-off\n\nNone.'; assistant "$now"; } >"$S/c9b.jsonl"
out=$(submit "$S/c9b.jsonl" "carry on")
check "pointer: a kick-off that only says none is not pointed at" '[[ $out != *"Suggested kick-off"* && $out == *"before anything else"* ]]'
{ compacted $'## Summary\nwork'; load "$now" session "$S/cfg/skills/session"; assistant "$now"; } >"$S/c10.jsonl"
out=$(submit "$S/c10.jsonl" "carry on")
check "first prompt: no kick-off and nothing to reload, silent" '[ -z "$out" ]'

# A session that never loaded the first skill is told to read it all the
# same; nothing is said of its text, and the others are those it had.
{
    load $feb kept "$S/cfg/skills/kept"
    kept_head "$now"
    boundary "$now" "$HEAD_ID"
    summary "$now" "$kick"
    jq -nc --arg ts "$now" '{type:"attachment",timestamp:$ts,attachment:{type:"invoked_skills",skills:[{name:"kept",path:"userSettings:kept",content:""}]}}'
    assistant "$now"
} >"$S/n1.jsonl"
never="Read \`session\` (~/sk/cfg/skills/session/SKILL.md) before anything else: this session has not loaded it since its last compaction."
out=$(submit "$S/n1.jsonl" "carry on")
check "never loaded: the first prompt still says to read the first skill, with the others it had" '[ "$(sed -n 1p <<<"$(context "$out")")" = "$never Load the others it had when the work needs them, not all now: \`kept\`." ]'
out=$(skills "$S/repo" "$S/n1.jsonl")
check "never loaded: at the compaction it says what was dropped, of the others only" '[[ $(head -1 <<<"$out") == *"\`kept\`. The compaction dropped the text of the others named here: a skill named in the summary or in a list of skills used is a name, not its text." ]]'
{ kept_head "$now"; boundary "$now" "$HEAD_ID"; summary "$now" "$kick"; assistant "$now"; } >"$S/n2.jsonl"
out=$(submit "$S/n2.jsonl" "carry on")
check "never loaded: with no other skills the line stops there" '[ "$(sed -n 1p <<<"$(context "$out")")" = "$never" ] && [[ $(sed -n 2p <<<"$(context "$out")") == "$point_a"* ]]'
out=$(skills "$S/repo" "$S/n2.jsonl")
check "never loaded: so does the line at the compaction" '[ "$(head -1 <<<"$out")" = "Read \`session\` (~/sk/cfg/skills/session/SKILL.md) before your next action: this session was just compacted." ]'
{ cat "$S/n2.jsonl"; load "$now" session "$S/cfg/skills/session"; assistant "$now"; } >"$S/n3.jsonl"
out=$(submit "$S/n3.jsonl" "carry on")
check "never loaded: once it is loaded after the compaction, no reminder" '[[ $(sed -n 1p <<<"$(context "$out")") == "$point_a"* && $out != *"before anything else"* ]]'
out=$(COMPACT_HANDOFF_FIRST_SKILL=no-such-skill submit "$S/n2.jsonl" "carry on")
check "never loaded: a first skill with no file is not mentioned" '[[ $(sed -n 1p <<<"$(context "$out")") == "$point_a"* && $out != *"no-such-skill"* && $out != *"before anything else"* ]]'
out=$(jq -n --arg t "$S/n2.jsonl" --arg cwd "$S/repo" '{prompt:"carry on",cwd:$cwd,transcript_path:$t,agent_id:"a1"}' | HOME=$R CLAUDE_CONFIG_DIR="$S/cfg" "$HOOK" idle-prompt)
check "never loaded: a subagent still gets nothing" '[ -z "$out" ]'
{ compacted "$kick" $'Base directory for this skill: /x\n\n# skill'; assistant "$now"; } >"$S/c11.jsonl"
out=$(skills "$S/repo" "$S/c11.jsonl")
check "reminder: where skill text was restored SessionStart speaks of old copies" '[[ $(head -1 <<<"$out") == *"\`kept\`. The compaction did not carry over the text of the skills named here: what was restored, if anything, is a copy from when each was loaded, cut short." && $out != *"dropped the text"* ]]'
out=$(submit "$S/c11.jsonl" "carry on")
check "reminder: the first prompt says nothing of the skills' text" '[ "$(sed -n 1p <<<"$(context "$out")")" = "$remind" ] && [[ $out != *"carry over the text"* && $out != *"dropped the text"* ]]'

# What was loaded in the messages the compaction kept is still held, so it is
# not called gone. Where the boundary does not say which those were, the
# reminder says that it cannot tell.
{ compacted "$kick" "" "$(load "$now" session "$S/cfg/skills/session")"; assistant "$now"; } >"$S/c14.jsonl"
out=$(submit "$S/c14.jsonl" "carry on")
check "kept messages: the first skill loaded in them is not to be read again" '[[ $(sed -n 1p <<<"$(context "$out")") == "$point_a"* ]] && [[ $out != *"before anything else"* && $out != *"dropped the text"* ]]'
{ compacted "$kick" "" "" ""; assistant "$now"; } >"$S/c15.jsonl"
out=$(submit "$S/c15.jsonl" "carry on")
check "kept messages: with a boundary that names none, the first prompt's reminder is the same" '[ "$(sed -n 1p <<<"$(context "$out")")" = "$remind" ]'
out=$(skills "$S/repo" "$S/c15.jsonl")
check "kept messages: and SessionStart says it cannot tell" '[[ $(head -1 <<<"$out") == *"\`kept\`. $DROPPED $EXCEPT" ]]'
{ compacted "$kick" "" "" 0a0a0a0a-not-in-the-transcript; assistant "$now"; } >"$S/c15b.jsonl"
out=$(skills "$S/repo" "$S/c15b.jsonl")
check "kept messages: so does one whose first kept record is not found" '[[ $(head -1 <<<"$out") == *"\`kept\`. $DROPPED $EXCEPT" ]]'

# A summary computed ahead is older than some of the messages the compaction
# kept: the user's own prompts among those written after it are counted, not
# one written before it or a relayed one.
kept_prompts() {
    load $feb session "$S/cfg/skills/session"
    load $feb kept "$S/cfg/skills/kept"
    kept_head "$(ago 7200)"
    human "$(ago 7000)" p-k0 "before the summary"
    for i in $(seq 1 "$1"); do human "$(ago 3600)" "p-k$i" "after it, $i"; done
    human "$(ago 3500)" p-kr "$agent_msg" peer
    boundary "$now" "$HEAD_ID"
    summary "$(ago 5400)" "$kick"
    used "$now" ""
    assistant "$now"
}
kept_prompts 2 >"$S/k2.jsonl"
out=$(submit "$S/k2.jsonl" "carry on")
check "kept prompts: the pointer says the note predates the owner's last ones kept" '[[ $(sed -n 2p <<<"$(context "$out")") == "$point_a"*", before the last 2 of the owner'"'"'s messages kept above: those and what followed them win where they differ$point_b" ]]'
kept_prompts 1 >"$S/k1.jsonl"
out=$(submit "$S/k1.jsonl" "carry on")
check "kept prompts: one is named in the singular" '[[ $(sed -n 2p <<<"$(context "$out")") == "$point_a"*", before the owner'"'"'s last message kept above: that and what followed it win where they differ$point_b" ]]'
kept_prompts 0 >"$S/k0.jsonl"
out=$(submit "$S/k0.jsonl" "carry on")
check "kept prompts: none after the summary, the pointer is as usual" '[[ $(sed -n 2p <<<"$(context "$out")") =~ written\ [A-Z][a-z]+\ [0-9]+\ [A-Z][a-z]+\ [0-9][0-9]:[0-9][0-9]\ [A-Z0-9+-]+\.\ Take ]]'

# A prompt longer than one argument may hold still gets the delivery, whether
# its record is known by prompt_id or by its text.
head -c 200000 /dev/zero | tr '\0' a >"$S/big.txt"
big_submit() { jq -n --arg cwd "$S/repo" --arg t "$1" --rawfile p "$S/big.txt" --arg pid "$2" '{hook_event_name:"UserPromptSubmit",prompt:$p,cwd:$cwd,transcript_path:$t} + (if $pid == "" then {} else {prompt_id:$pid} end)' | HOME=$R CLAUDE_CONFIG_DIR="$S/cfg" "$HOOK" idle-prompt; }
out=$(big_submit "$S/c1.jsonl" p-now)
check "long prompt: a 200 KB prompt gets the delivery" '[[ $(context "$out") == *"$point_a"* && $(context "$out") == *"$MARK" ]]'
{ cat "$S/c1.jsonl"; jq -nc --arg ts "$now" --rawfile c "$S/big.txt" '{type:"user",timestamp:$ts,promptId:"p-big",origin:{kind:"human"},message:{content:$c}}'; } >"$S/big.jsonl"
out=$(big_submit "$S/big.jsonl" "")
check "long prompt: its own record, known by its text, is not an earlier prompt" '[[ $(context "$out") == *"$point_a"* ]]'

# Only a load reads a skill again: a Skill call, or a Read of its file whole.
# An Edit, a Read of part of it, or of another checkout's copy, does not.
rangedres() { jq -nc --arg ts "$1" --arg p "$2" '{type:"user",timestamp:$ts,toolUseResult:{type:"text",file:{filePath:$p,content:"text",startLine:5,numLines:3,totalLines:20}},message:{content:[{type:"tool_result",content:"text"}]}}'; }
skill "$S/other-checkout/skills/session"
{ compacted; editres "$now" "$S/cfg/skills/session/SKILL.md"; assistant "$now"; } >"$S/l1.jsonl"
out=$(submit "$S/l1.jsonl" "carry on")
check "loaded: an Edit of the first skill's file does not count" '[ "$(sed -n 1p <<<"$(context "$out")")" = "$remind" ]'
{ compacted; rangedres "$now" "$S/cfg/skills/session/SKILL.md"; assistant "$now"; } >"$S/l2.jsonl"
out=$(submit "$S/l2.jsonl" "carry on")
check "loaded: a Read of part of it does not count" '[ "$(sed -n 1p <<<"$(context "$out")")" = "$remind" ]'
{ compacted; readres "$now" "$S/other-checkout/skills/session/SKILL.md"; assistant "$now"; } >"$S/l3.jsonl"
out=$(submit "$S/l3.jsonl" "carry on")
check "loaded: a Read of another checkout's copy does not count" '[ "$(sed -n 1p <<<"$(context "$out")")" = "$remind" ]'
{ compacted; readres "$now" "$S/cfg/skills/kept/SKILL.md"; editres "$now" "$S/cfg/skills/kept/SKILL.md"; assistant "$now"; } >"$S/l4.jsonl"
out=$(submit "$S/l4.jsonl" "carry on")
check "loaded: the others go by the same rule, a whole Read taking one off the list" '[[ $(sed -n 1p <<<"$(context "$out")") == "Read \`session\` ("*"before anything else: this session has not loaded it since its last compaction." ]]'
{ compacted; editres "$now" "$S/cfg/skills/kept/SKILL.md"; assistant "$now"; } >"$S/l5.jsonl"
out=$(submit "$S/l5.jsonl" "carry on")
check "loaded: and an Edit leaving it on" '[ "$(sed -n 1p <<<"$(context "$out")")" = "$remind" ]'

# Only this hook's mark on a line of its own is a delivery: another hook's
# output quoting a message that carries it mid-line is not.
{ cat "$S/c1.jsonl"; added "$now" "Messages queued for this session: - 1. from other, queued Sat 12 Dec 10:00: see $MARK there"; } >"$S/m1.jsonl"
out=$(submit "$S/m1.jsonl" "and then?" p-next)
check "mark: quoted mid-line in another hook's output, the delivery is still made" '[[ $(context "$out") == *"$point_a"* ]]'
{ cat "$S/c1.jsonl"; jq -nc --arg ts "$now" --arg o "$(jq -nc --arg t "$ctx" '{hookSpecificOutput:{hookEventName:"UserPromptSubmit",additionalContext:$t}}')" '{type:"attachment",timestamp:$ts,attachment:{type:"hook_success",hookName:"UserPromptSubmit",hookEvent:"UserPromptSubmit",stdout:$o,content:""}}'; } >"$S/m2.jsonl"
out=$(submit "$S/m2.jsonl" "and then?" p-next)
check "mark: recorded only inside a hook's JSON output, it still counts" '[ -z "$out" ]'

# The record of skills used is told by its own type: another record whose
# text holds the same words is not taken for it.
decoy() { jq -nc --arg ts "$now" '{type:"attachment",timestamp:$ts,attachment:{type:"attachment_answer",answer:{type:"invoked_skills",skills:[{name:"session",content:""}]}}}'; }
{ compacted; decoy; assistant "$now"; } >"$S/d1.jsonl"
out=$(skills "$S/repo" "$S/d1.jsonl")
check "skills used: a decoy record naming invoked_skills is not the record" '[[ $(head -1 <<<"$out") == *"$DROPPED"* && $out != *"did not carry over the text"* ]]'

# A NUL byte in the transcript turns it binary to rg and grep alike; the
# delivery is made either way, with rg and without it.
{ printf 'junk\0junk\n'; cat "$S/c1.jsonl"; } >"$S/nul.jsonl"
out=$(submit "$S/nul.jsonl" "carry on")
check "nul: a transcript with a NUL byte still gets the delivery" '[ "$(sed -n 1p <<<"$(context "$out")")" = "$remind" ] && [[ $(context "$out") == *"$point_a"* ]]'
# A PATH with every command but rg: each directory holding rg is stood in for
# by links to its other commands.
mkdir -p "$S/norg"
norg_path=$S/norg
IFS=: read -ra path_dirs <<<"$PATH"
for d in "${path_dirs[@]}"; do
    if [ -x "$d/rg" ]; then
        for f in "$d"/*; do [ "${f##*/}" = rg ] || ln -sf "$f" "$S/norg/" 2>/dev/null; done
    else
        norg_path+=":$d"
    fi
done
out=$(PATH=$norg_path submit "$S/nul.jsonl" "carry on")
check "nul: so does it through the grep fallback" '! PATH=$norg_path command -v rg >/dev/null && [ "$(sed -n 1p <<<"$(context "$out")")" = "$remind" ] && [[ $(context "$out") == *"$point_a"* ]]'

out=$(skills "$S/repo" "$S/c1.jsonl")
check "session-start: leads with the first skill to read, the others, and why" '[ "$(head -1 <<<"$out")" = "Read \`session\` (~/sk/cfg/skills/session/SKILL.md) before your next action: this session was just compacted. Load the others it had when the work needs them, not all now: \`kept\`. $DROPPED" ]'
check "session-start: then the summary note and the state block" '[[ $(sed -n 3p <<<"$out") == "The conversation above is a summary of this session, not the conversation itself. For a specific the summary lacks"* && $out == *"Current state, read from disk"* ]]'
out=$(skills "$S/repo" "$S/c14.jsonl")
check "session-start: a skill loaded in the kept messages is not named" '[ "$(head -1 <<<"$out")" = "Load the skills this session had when the work needs them, not all now: \`kept\`. That is because this session was just compacted. $DROPPED" ]'
# The boundary of the compaction being reported may not be written yet when
# the hook runs: an older one says nothing of what this one kept.
{
    load $feb session "$S/cfg/skills/session"
    kept_head $feb
    load $feb kept "$S/cfg/skills/kept"
    boundary $feb "$HEAD_ID"
    summary $feb "$kick"
    used $feb ""
    load "$now" session "$S/cfg/skills/session"
} >"$S/c16.jsonl"
out=$(skills "$S/repo" "$S/c16.jsonl")
check "session-start: an earlier compaction's boundary is not taken for this one's" '[[ $(head -1 <<<"$out") == "Read \`session\` ("*"\`kept\`. $DROPPED $EXCEPT" ]]'

# With no text restored, only what was loaded from the kept messages on is
# held: `edited` and `linked` both changed, `edited` was loaded ahead of them.
{ load $feb edited "$S/cfg/skills/edited"; compacted; } >"$S/c12a.jsonl"
out=$(skills "$S/repo" "$S/c12a.jsonl")
check "session-start: with no text restored, no copy is called superseded" '[[ $out != *"Of the skills"* ]]'
{ load $feb edited "$S/cfg/skills/edited"; compacted "$kick" "" "$(load $feb linked "$S/cfg/skills/linked")"; } >"$S/c12b.jsonl"
out=$(skills "$S/repo" "$S/c12b.jsonl")
check "session-start: a changed skill loaded in the kept messages is called superseded" 'grep -qxF "    linked  ~/sk/cfg/skills/linked/SKILL.md" <<<"$out" && [[ $out != *"edited  "* ]]'
{ cat "$S/c12b.jsonl"; human "$now" p-before "earlier"; assistant "$(ago $((5 * 3600)))"; } >"$S/c13.jsonl"
out=$(submit "$S/c13.jsonl" "carry on")
check "idle after a compaction: only a skill loaded from the kept messages on is called superseded" 'grep -qxF "    linked  ~/sk/cfg/skills/linked/SKILL.md" <<<"$out" && [[ $out != *"edited  "* && $out != "{"* ]]'
{ cat "$S/c12b.jsonl"; assistant "$(ago $((5 * 3600)))"; } >"$S/c12.jsonl"
ctx=$(context "$(submit "$S/c12.jsonl" "carry on")")
check "first prompt: an idle note follows the short block in one output" '[[ $(sed -n 1p <<<"$ctx") == "Read \`session\` ("* && $ctx == *"$MARK"$'"'"'\n\n'"'"'"This session'"'"'s previous turn ended about 5 hours ago"*"    linked  ~/sk/cfg/skills/linked/SKILL.md"* ]]'

# Claude Code caps what one hook adds at 10,000 characters. A list of changed
# files far longer than that is cut, after the short block.
for i in $(seq 1 300); do
    d="$S/repo/.agents/a-directory-with-quite-a-long-name-$i"
    mkdir -p "$d" && echo text >"$d/notes.md"
    readres $feb "$d/notes.md"
done >"$S/long-list.jsonl"
{ compacted; cat "$S/long-list.jsonl"; assistant "$(ago $((5 * 3600)))"; } >"$S/c17.jsonl"
ctx=$(context "$(submit "$S/c17.jsonl" "carry on")")
check "cap: the list alone would be over it" '[ "$(skills "$S/repo" "$S/long-list.jsonl" | wc -c)" -gt 10000 ]'
check "cap: a first prompt's context stays under it" '[ "${#ctx}" -gt 5000 ] && [ "${#ctx}" -lt 10000 ]'
check "cap: the reminder, the pointer and the mark come ahead of the cut" '[ "$(sed -n 1p <<<"$ctx")" = "$remind" ] && [ "$(sed -n 3p <<<"$ctx")" = "$MARK" ] && [[ $(tail -1 <<<"$ctx") == "[The list is cut here by the hook"* ]]'
{ cat "$S/c17.jsonl"; human "$now" p-before "earlier"; assistant "$(ago $((5 * 3600)))"; } >"$S/c18.jsonl"
out=$(submit "$S/c18.jsonl" "carry on")
check "cap: a later prompt's idle note stays under it too" '[ "${#out}" -gt 5000 ] && [ "${#out}" -lt 10000 ] && [[ $out != "{"* ]]'

# A tool failing under the hook: jq as it is, but failing with exit 2 on the
# call that builds the output.
mkdir -p "$S/fakebin"
printf '#!/bin/sh\nfor a in "$@"; do case $a in *systemMessage*) echo partial; exit 2 ;; esac; done\nexec "%s" "$@"\n' "$(command -v jq)" >"$S/fakebin/jq"
chmod +x "$S/fakebin/jq"
err=$(PATH="$S/fakebin:$PATH" submit "$S/c1.jsonl" "carry on" 2>&1 >/dev/null)
out=$(PATH="$S/fakebin:$PATH" submit "$S/c1.jsonl" "carry on" 2>/dev/null); rc=$?
check "no blocked prompt: a failure while building the output is a non-blocking exit with the line on stderr" '[ "$rc" -eq 1 ] && [ -z "$out" ] && [ "$err" = "compact-handoff: a step of the UserPromptSubmit hook failed (exit 2), so nothing was added" ]'
# Here the warning's own JSON can be made, so it goes out as that.
printf '#!/bin/sh\nfor a in "$@"; do case $a in *additionalContext:\\ \\$t*) exit 3 ;; esac; done\nexec "%s" "$@"\n' "$(command -v jq)" >"$S/fakebin/jq"
out=$(PATH="$S/fakebin:$PATH" submit "$S/c1.jsonl" "carry on" 2>/dev/null); rc=$?
check "no blocked prompt: so is one where the warning can still be built, as a systemMessage" '[ "$rc" -eq 0 ] && [ "$(jq -c . <<<"$out")" = "{\"systemMessage\":\"compact-handoff: a step of the UserPromptSubmit hook failed (exit 3), so nothing was added\"}" ]'
printf '#!/bin/sh\nfor a in "$@"; do case $a in *"(input | fromjson) as \\$q"*) exit 3 ;; esac; done\nexec "%s" "$@"\n' "$(command -v jq)" >"$S/fakebin/jq"
out=$(PATH="$S/fakebin:$PATH" submit "$S/c1.jsonl" "carry on" 2>/dev/null); rc=$?
check "no blocked prompt: a transcript that cannot be read after the boundary is said, not passed over" '[ "$rc" -eq 0 ] && [ "$(jq -r .systemMessage <<<"$out")" = "compact-handoff: could not read the transcript since the last compaction, so no kick-off pointer or reload reminder was added" ]'
check "settings: UserPromptSubmit runs idle-prompt" '[ "$(jq -r '"'"'[.hooks.UserPromptSubmit[].hooks[].command | select(test("compact-handoff"))] | join(",")'"'"' "$HERE/../settings.json")" = "\$HOME/dotfiles/claude/hooks/compact-handoff.sh idle-prompt" ]'

out=$(jq -n '{session_id:"s3",compact_summary:"## Summary\nno kick-off"}' | "$HOOK" post)
check "post: silent when the summary has none of the sections" '[ -z "$out" ]'

W='"agent_id":"a1","agent_type":"general-purpose"'
out=$(echo "{\"trigger\":\"auto\",\"custom_instructions\":null,$W}" | "$HOOK" pre)
check "subagent: pre prints nothing" '[ -z "$out" ]'
out=$(jq -n '{compact_summary:"## Suggested kick-off\nGo on.",agent_id:"a1"}' | "$HOOK" post)
check "subagent: post prints nothing" '[ -z "$out" ]'
out=$(echo "{\"source\":\"compact\",\"transcript_path\":\"/x\",$W}" | "$HOOK" session-start)
check "subagent: session-start prints only the worker note" '[[ $out == "Your context was just compacted"* && $out == *"ask the agent that started you"* && $out != *"Current state"* && $out != *"transcript"* ]]'
out=$(echo '{"trigger":"auto","custom_instructions":null,"agent_id":""}' | "$HOOK" pre)
check "subagent: an empty agent_id is the main session" '[[ $out == *"keep-list guidance"* ]]'

printf '\n%d passed, %d failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
