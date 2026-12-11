#!/usr/bin/env bash
# Exercises claude/hooks/subagent-start.sh and its entry in settings.json.
set -u

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOOK="$HERE/../hooks/subagent-start.sh"
SETTINGS="$HERE/../settings.json"

pass=0
fail=0
check() {
    if eval "$2"; then pass=$((pass + 1)); printf 'ok   - %s\n' "$1"
    else fail=$((fail + 1)); printf 'FAIL - %s\n' "$1"; fi
}

out=$(printf '{"hook_event_name":"SubagentStart","agent_id":"a1","agent_type":"Explore"}' | "$HOOK")
check "exits 0" '[ $? -eq 0 ]'
check "output is one JSON object" 'jq -e . <<<"$out" > /dev/null'
check "names the event" '[ "$(jq -r .hookSpecificOutput.hookEventName <<<"$out")" = SubagentStart ]'
ctx=$(jq -r .hookSpecificOutput.additionalContext <<<"$out")
check "says it is a subagent" '[[ $ctx == "You are a subagent"* ]]'
# Claude Code cuts a hook's context at 10,000 characters; this one is paid
# for by every subagent, so it is held far below that.
check "stays short" '[ ${#ctx} -lt 800 ]'
check "settings: SubagentStart runs the hook for every agent type" '[ "$(jq -r '"'"'.hooks.SubagentStart[] | select(.matcher == null) | .hooks[0].command'"'"' "$SETTINGS")" = "\$HOME/dotfiles/claude/hooks/subagent-start.sh" ]'

printf '%s passed, %s failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
