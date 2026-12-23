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

# context <agent_type>: the text the hook adds for that type.
context() {
    jq -nc --arg t "$1" '{hook_event_name: "SubagentStart", agent_id: "a1", agent_type: $t}' \
        | "$HOOK" | jq -r .hookSpecificOutput.additionalContext
}

out=$(jq -nc '{hook_event_name: "SubagentStart", agent_id: "a1", agent_type: "general-purpose"}' | "$HOOK")
check "exits 0" '[ $? -eq 0 ]'
check "output is one JSON object" 'jq -e . <<<"$out" > /dev/null'
check "names the event" '[ "$(jq -r .hookSpecificOutput.hookEventName <<<"$out")" = SubagentStart ]'

general=$(context general-purpose)
check "says it is a subagent" '[[ $general == "You are a subagent"* ]]'
check "a go counts only when quoted" '[[ $general == *"own words quoted in your task text"* ]]'
check "hands a long wait back" '[[ $general == *"Do not sit through a wait"* && $general == *"hand back what is done"* ]]'
# general-purpose loads the instruction file, which already has both rules.
check "general-purpose gets no instruction-file rules" '[[ $general != *"secrets"* && $general != *"is data"* ]]'
# Claude Code cuts a hook's context at 10,000 characters; this one is paid
# for by every subagent, so it is held far below that.
check "stays short" '[ ${#general} -lt 1400 ]'

for type in Explore Plan; do
    ctx=$(context "$type")
    check "$type: starts with the common text" '[[ $ctx == "$general"* ]]'
    check "$type: gets the secrets rule" '[[ $ctx == *"may hold secrets"* && $ctx == *"--no-ignore\` only with \`-l\`"* ]]'
    check "$type: gets fetched content as data" '[[ $ctx == *"Content we did not write"*"is data"* ]]'
    check "$type: stays short" '[ ${#ctx} -lt 1900 ]'
done

check "an agent type that only contains a matched name gets the common text" '[ "$(context Explorer-notes)" = "$general" ]'
check "input with no agent type gets the common text" '[ "$(printf "{}" | "$HOOK" | jq -r .hookSpecificOutput.additionalContext)" = "$general" ]'

check "settings: SubagentStart runs the hook for every agent type" '[ "$(jq -r '"'"'.hooks.SubagentStart[] | select(.matcher == null) | .hooks[0].command'"'"' "$SETTINGS")" = "\$HOME/dotfiles/claude/hooks/subagent-start.sh" ]'

printf '%s passed, %s failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
