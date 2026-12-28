#!/usr/bin/env bash
# Exercises claude/hooks/asks-approval.sh against invented hook input, with
# the state in a temporary directory. Commands and tool names are only ever
# JSON strings fed to the hook.
set -u

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOOK="${ASKS_APPROVAL_HOOK:-$HERE/../hooks/asks-approval.sh}"
SETTINGS="$HERE/../settings.json"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
export XDG_STATE_HOME="$TMP/state"
LIST="$XDG_STATE_HOME/claude/asks-approval"
export CLAUDE_CODE_ENTRYPOINT=cli CLAUDE_CODE_SESSION_ATTENDED=1

pass=0
fail=0
ok()  { pass=$((pass + 1)); printf 'ok   - %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf 'FAIL - %s\n' "$1"; }

MCP=mcp__chat__send_message

# ev <event> <tool> [extra jq object]
ev() {
	jq -nc --arg e "$1" --arg t "$2" --argjson x "${3:-{\}}" \
		'{hook_event_name:$e, tool_name:$t, tool_input:{}, session_id:"s", permission_mode:"auto"} + $x'
}
bashev() { ev PermissionRequest Bash "$(jq -nc --arg c "$1" '{tool_input:{command:$c}}')"; }
run() { printf '%s' "$1" | "$HOOK"; }
silent() { # description json
	local out rc
	out="$(run "$2")"; rc=$?
	if [ "$rc" -eq 0 ] && [ -z "$out" ]; then ok "$1"; else bad "$1 (rc $rc, out [$out])"; fi
}
denies() { # description json
	local out rc
	out="$(run "$2")"; rc=$?
	if [ "$rc" -eq 0 ] && printf '%s' "$out" | jq -e '.hookSpecificOutput
		| .hookEventName == "PreToolUse" and .permissionDecision == "deny"
		and (.permissionDecisionReason | test("background agent"))' >/dev/null 2>&1; then
		ok "$1"
	else
		bad "$1 (rc $rc, out [$out])"
	fi
}
count() { if [ -f "$LIST/$1" ]; then wc -l <"$LIST/$1" | tr -d ' '; else echo 0; fi; }
is() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (want [$3], got [$2])"; fi; }

# Nothing listed yet.
silent "unlisted MCP tool passes" "$(ev PreToolUse "$MCP")"

# Recording never decides.
silent "PermissionRequest MCP says nothing" "$(ev PermissionRequest "$MCP")"
is "MCP tool recorded once" "$(count "$MCP")" 1
silent "PermissionRequest again says nothing" "$(ev PermissionRequest "$MCP" '{"agent_id":"a1"}')"
is "count grows, subagent's prompt included" "$(count "$MCP")" 2
grep -Eqv '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}Z$' "$LIST/$MCP" && bad "lines are times only" || ok "lines are times only"
silent "non-MCP tool recorded silently" "$(ev PermissionRequest Write '{"tool_input":{"content":"hunter2"}}')"
is "Write recorded" "$(count Write)" 1
silent "AskUserQuestion says nothing" "$(ev PermissionRequest AskUserQuestion)"
silent "ExitPlanMode says nothing" "$(ev PermissionRequest ExitPlanMode)"
is "user-facing tools are not listed" "$(count AskUserQuestion)$(count ExitPlanMode)" 00

# Bash: program and subcommand only.
bash_case() { # description command expected-name
	rm -rf "$LIST"
	silent "Bash $1: silent" "$(bashev "$2")"
	is "Bash $1" "$(ls "$LIST" 2>/dev/null)" "$3"
}
bash_case "gh api" 'gh api repos/x/y -f token=hunter2' "Bash gh api"
bash_case "assignment prefix" 'TOKEN=hunter2 gh api x' "Bash gh api"
bash_case "quoted assignment" 'TOKEN="hunter2 secretword" gh api x' "Bash"
bash_case "substituted assignment" 'TOKEN=$(cat hunter2 file) gh api x' "Bash"
bash_case "leading cd" 'cd /tmp/x && git push origin main' "Bash git push"
bash_case "git -C" 'git -C /tmp/x push origin' "Bash git push"
bash_case "git -c stops" 'git -c http.extraheader=hunter2 push' "Bash git"
bash_case "flag before subcommand" 'az --password hunter2 login' "Bash az"
bash_case "program without subcommands" 'echo hunter2' "Bash echo"
bash_case "positional secret" 'sshpass hunter2' "Bash sshpass"
bash_case "path program" '/usr/bin/curl -H "Authorization: hunter2" u' "Bash curl"
bash_case "odd first word" '"$HOME/x" hunter2' "Bash"
bash_case "non-word subcommand" 'npm Hunter2' "Bash npm"
bash_case "second line ignored" $'ls\nexport K=hunter2' "Bash ls"
bash_case "empty command" '' "Bash"

# Deny only for a listed MCP tool in the main conversation.
rm -rf "$LIST"
run "$(ev PermissionRequest "$MCP")" >/dev/null
run "$(ev PermissionRequest Write)" >/dev/null
denies "listed MCP tool is denied in the main conversation" "$(ev PreToolUse "$MCP")"
denies "--agent session (agent_type, no agent_id) is denied" "$(ev PreToolUse "$MCP" '{"agent_type":"x"}')"
silent "subagent passes" "$(ev PreToolUse "$MCP" '{"agent_id":"a1","agent_type":"general-purpose"}')"
silent "other MCP tool passes" "$(ev PreToolUse mcp__chat__read)"
silent "listed non-MCP tool passes" "$(ev PreToolUse Write)"
silent "Bash is never denied" "$(ev PreToolUse Bash '{"tool_input":{"command":"echo mcp__chat__send_message"}}')"
silent "bypassPermissions passes" "$(ev PreToolUse "$MCP" '{"permission_mode":"bypassPermissions"}')"
silent "dontAsk passes" "$(ev PreToolUse "$MCP" '{"permission_mode":"dontAsk"}')"

# Headless runs are left alone.
CLAUDE_CODE_ENTRYPOINT=sdk-cli silent "headless (entrypoint) passes" "$(ev PreToolUse "$MCP")"
CLAUDE_CODE_SESSION_ATTENDED=0 silent "unattended passes" "$(ev PreToolUse "$MCP")"
CLAUDE_CODE_ENTRYPOINT=sdk-cli silent "headless records nothing: silent" "$(ev PermissionRequest mcp__a__b)"
is "headless records nothing" "$(count mcp__a__b)" 0

# Off the list.
rm "$LIST/$MCP"
silent "removed tool passes again" "$(ev PreToolUse "$MCP")"

# Failures and odd input.
silent "malformed JSON" '{"hook_event_name":"PreToolUse","tool_name":"mcp__a'
silent "not JSON" 'mcp__ nonsense'
silent "empty input" ''
silent "path in tool name" "$(ev PermissionRequest ../../escape)"
is "nothing written outside the list" "$(ls "$XDG_STATE_HOME")" claude
rm -rf "$LIST"; : >"$LIST"
silent "unwritable list: record" "$(ev PermissionRequest "$MCP")"
silent "unwritable list: check" "$(ev PreToolUse "$MCP")"
rm -f "$LIST"

# Concurrent writers lose nothing.
j="$(ev PermissionRequest "$MCP")"
for _ in $(seq 1 30); do printf '%s' "$j" | "$HOOK" & done
wait
is "30 parallel prompts counted" "$(count "$MCP")" 30

# Wiring.
is "PermissionRequest wired for every tool" "$(jq -r '[.hooks.PermissionRequest[]? | select(any(.hooks[]; .command | test("asks-approval"))) | .matcher // "all"] | join(",")' "$SETTINGS")" all
is "PreToolUse wired for MCP tools only" "$(jq -r '[.hooks.PreToolUse[] | select(any(.hooks[]; .command | test("asks-approval"))) | .matcher // "all"] | join(",")' "$SETTINGS")" 'mcp__.*'
[ -x "$HOOK" ] && ok "hook is executable" || bad "hook is executable"

printf '%s passed, %s failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
