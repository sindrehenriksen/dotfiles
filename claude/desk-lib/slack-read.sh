#!/usr/bin/env bash
# One restricted, read-only call to the account's own Slack connector, for
# every desk caller that reads Slack (the follow pass, follow-slack.sh; the
# desk surface's alerts, claude/desk-alerts). Sourced after common.sh,
# timeout.sh, model-call.sh and steps.sh; slack-text.jq parses what it reads.
#
# The call's only tools are the read tools its config names, every call
# pinned by the deny hook to arguments the caller built, so the connector's
# sending tools are never within reach. The tools come from the account's
# own connector, which no --mcp-config file can name, so this is the one
# desk call without --strict-mcp-config: `connector_url` is instead the only
# MCP server its settings admit (`allowedMcpServers`), and the connectors
# are waited for before the first turn, which a headless call otherwise
# starts without.
set -u

# desk_slack_read <pass> <config> <calls json> <out_dir> <n>
# Makes exactly the reads in <calls>, [{tool: <kind>, args}], where <config>
# names each kind's tool as `<kind>_tool` (channel_tool, thread_tool, …),
# along with `connector_url`, `prompt` (a template whose {{calls}} becomes
# one `<tool> <arguments>` line per read), and optionally `model`,
# `timeout` and `max_output_tokens`. Every `<kind>_tool` the config names is
# allowed, each pinned to its own reads in <calls>, none for a kind with
# none. The call's stream is <out_dir>/slack-<n>-stream.jsonl; its tool
# uses and raw results are appended to <out_dir>/slack-uses.jsonl and
# slack-results-raw.jsonl, a result saved past the output limit to
# <out_dir>/slack-spill (desk_resolve_spills reads it back).
desk_slack_read() {
	local pass="$1" cfg="$2" calls="$3" out_dir="$4" n="$5"
	local tools url scratch pinned settings hook out model hook_tools="" t
	tools="$(jq -c '[to_entries[] | select(.key | endswith("_tool")) | {kind: (.key | sub("_tool$"; "")), name: .value}]' <<< "$cfg")"
	url="$(jq -r '.connector_url' <<< "$cfg")"
	hook="${DESK_DENY_HOOK_SCRIPT:-$DESK_LIB_DIR/deny-unlisted-tool.sh}"
	scratch="$(desk_scratch_dir "$pass-slack")"
	pinned="$scratch/pinned-args.json"
	jq -c --argjson tools "$tools" '. as $c | [$tools[] | .kind as $k | {key: .name, value: [$c[] | select(.tool == $k) | .args]}] | from_entries' \
		<<< "$calls" > "$pinned"
	while IFS= read -r t; do hook_tools="$hook_tools $(desk_shq "$t")"; done < <(jq -r '.[].name' <<< "$tools")
	settings="$scratch/deny-hook-settings.json"
	jq -n --arg url "$url" --arg cmd "$(desk_shq "$hook") --pinned $(desk_shq "$pinned") --$hook_tools" \
		'{allowedMcpServers: [{serverUrl: $url}],
		  hooks: {PreToolUse: [{hooks: [{type: "command", command: $cmd, timeout: 10}]}]}}' > "$settings"
	desk_render_prompt "$(desk_prompt_path "$(jq -r '.prompt' <<< "$cfg")")" \
		"$(jq -c --argjson tools "$tools" \
			'{calls: (map(.tool as $k | ($tools[] | select(.kind == $k) | .name) + " " + (.args | tojson)) | join("\n"))}' <<< "$calls")" > "$scratch/prompt.txt"
	model="$(jq -r '.model // empty' <<< "$cfg")"
	out="$out_dir/slack-$n-stream.jsonl"
	(
		# A low limit, as for the ticket fetch: a long result is saved to a
		# file the runner reads and stays out of the call's context.
		export MAX_MCP_OUTPUT_TOKENS="$(jq -r '.max_output_tokens // 2000' <<< "$cfg")"
		export MCP_CONNECTION_NONBLOCKING=false
		desk_call_model --scratch "$scratch" --prompt-file "$scratch/prompt.txt" \
			--allowed-tools "$(jq -r 'map(.name) | join(",")' <<< "$tools")" --tools "" --restricted true \
			--settings "$settings" --max-budget-usd "$(jq -r '.max_budget_usd // empty' <<< "$cfg" | grep . || desk_max_budget_usd)" \
			${model:+--model "$model"} --spill-dir "$out_dir/slack-spill" \
			--timeout "$(jq -r '.timeout // 300' <<< "$cfg")" \
			--config-dir "${CLAUDE_CONFIG_DIR:-$HOME/.claude}" --out "$out"
	) > /dev/null
	rm -rf "$scratch"
	desk_extract_tool_uses "$out" >> "$out_dir/slack-uses.jsonl"
	desk_extract_tool_results "$out" >> "$out_dir/slack-results-raw.jsonl"
}

# desk_slack_resolve <out_dir>
# The results so far, each saved past the output limit read back from its
# file, as <out_dir>/slack-results.jsonl, which desk_slack_pairs reads.
desk_slack_resolve() {
	desk_resolve_spills "$1/slack-results-raw.jsonl" "$1/slack-spill" > "$1/slack-results.jsonl"
}

# desk_slack_pairs <config> <out_dir> <kind>
# Every {input, text} pair of the reads of <kind> so far
# (desk_tool_call_pairs), after desk_slack_resolve.
desk_slack_pairs() {
	desk_tool_call_pairs "$2/slack-uses.jsonl" "$2/slack-results.jsonl" "$(jq -r --arg k "$3" '.[$k + "_tool"]' <<< "$1")"
}
