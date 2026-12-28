#!/usr/bin/env bash
# Learns which tools raise an approval prompt on this machine, and keeps the
# MCP ones out of the main conversation, where a prompt stops everything
# until it is answered. It only denies or stays silent: never allows.
#
# PermissionRequest (every tool): appends the time to one file per tool in
# ${XDG_STATE_HOME:-~/.local/state}/claude/asks-approval/, so a file's first
# and last lines are first and last seen and its line count the count. Bash
# is filed as program and subcommand only (`Bash gh api`), never arguments,
# which can hold secrets; of a chain, the first command after a `cd`.
# AskUserQuestion and ExitPlanMode are meant for the user and left out.
# PreToolUse (matcher `mcp__.*`): denies a listed tool in the main
# conversation. A call from a subagent carries `agent_id` and passes, so
# the approval comes up there.
#
# Both leave headless runs alone, and PreToolUse also the modes that do not
# prompt. A short append needs no lock.
#
# See the list:          wc -l ~/.local/state/claude/asks-approval/*
# Take a tool off it:    rm ~/.local/state/claude/asks-approval/<tool>
#
# Never fails the session: every path exits 0, silently, when in doubt.
set -u

case "${CLAUDE_CODE_ENTRYPOINT:-}" in sdk-*) exit 0 ;; esac
[ "${CLAUDE_CODE_SESSION_ATTENDED:-}" = 0 ] && exit 0
command -v jq >/dev/null 2>&1 || exit 0

# Four lines: event, subagent or main, permission mode, list name (empty if
# the tool name is not safe as a file name).
fields="$(jq -r '
    def assigned:
        if (.[0] // "" | test("^[A-Za-z_][A-Za-z0-9_]*\\+?=")) then
            # a quoted or substituted value can span words: give up
            if (.[0] | test("[\"\u0027`\\\\$(]")) then [] else .[1:] | assigned end
        else . end;
    def bashname:
        (.tool_input.command? // "" | tostring | split("\n")[0] // "")
        | sub("^\\s*cd\\s+[A-Za-z0-9_./~-]+\\s*(&&|;)\\s*"; "")
        | [splits("[ \t]+") | select(. != "")] | assigned
        | (.[0] // "" | sub("^(/[A-Za-z0-9_.-]+)*/"; "")) as $p
        | if ($p | test("^[a-z][a-z0-9._-]{0,30}$") | not) then "Bash"
          else
            .[1:]
            | if $p == "git" and .[0] == "-C" and (.[1] // "" | test("^[A-Za-z0-9_./~-]+$"))
              then .[2:] else . end
            | (.[0] // "") as $s
            | if ($p | IN("gh", "git", "az", "kubectl", "docker", "npm", "pnpm",
                          "brew", "terraform", "gcloud", "cargo", "supabase",
                          "claude", "op", "mise", "uv", "pip", "launchctl",
                          "defaults", "security"))
                 and ($s | test("^[a-z][a-z-]{0,20}$"))
              then "Bash \($p) \($s)" else "Bash \($p)" end
          end;
    .hook_event_name,
    (if (.agent_id // "") == "" then "main" else "sub" end),
    (.permission_mode // "" | tostring | split("\n")[0]),
    (.tool_name // "" | tostring
     | if (test("^[A-Za-z0-9_][A-Za-z0-9_.:-]*\\z") | not) then ""
       elif IN("AskUserQuestion", "ExitPlanMode") then "" else . end) as $t
    | if $t == "Bash" then bashname else $t end
' 2>/dev/null)" || exit 0

{ read -r event; read -r who; read -r mode; read -r name; } <<<"$fields"
[ -n "${name:-}" ] || exit 0
list="${XDG_STATE_HOME:-${HOME:-}/.local/state}/claude/asks-approval"

case "$event" in
PermissionRequest)
    umask 077
    mkdir -p "$list" 2>/dev/null || exit 0
    { date -u +%Y-%m-%dT%H:%M:%SZ >>"$list/$name"; } 2>/dev/null
    ;;
PreToolUse)
    [ "$who" = main ] || exit 0
    case "$mode" in bypassPermissions | dontAsk) exit 0 ;; esac
    case "$name" in mcp__*) ;; *) exit 0 ;; esac
    [ -f "$list/$name" ] || exit 0
    jq -nc --arg r "$name has asked for approval before, and a prompt here stops this conversation until it is answered. Give this one action to a background agent, with its exact content and the user's own words asking for it, and carry on meanwhile." \
        '{hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: $r}}'
    ;;
esac
exit 0
