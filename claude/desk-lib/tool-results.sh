#!/usr/bin/env bash
# Reads a call's tool_use/tool_result pairs out of its stream-json
# extraction (model-call.sh), keyed by tool_use_id: what the runner trusts
# of a call is what its tools returned, never its prose.
set -u

# Every text block of one tool_result, joined: `content` is a bare string
# or an array of content blocks.
_DESK_JQ_RESULT_TEXT='if (.content | type) == "string" then .content
	elif (.content | type) == "array" then [.content[] | select(.type == "text") | .text] | join("\n")
	else "" end'

# desk_tool_call_pairs <tool-uses.jsonl> <tool-results.jsonl> <tool-name>
# Every {input, text} pair for calls to <tool-name>, in call order, `text`
# "" for a result that never arrived. A JSON array, `[]` when either file
# is missing or nothing matches.
desk_tool_call_pairs() {
	local uses_file="$1" results_file="$2" tool_name="$3"
	if [ ! -f "$uses_file" ] || [ ! -f "$results_file" ]; then
		echo '[]'
		return
	fi
	# The results are read by jq itself: a long search's run to megabytes,
	# past what one argument may hold.
	jq -cs --arg tool "$tool_name" --slurpfile results "$results_file" '
		($results | map({(.tool_use_id): ('"$_DESK_JQ_RESULT_TEXT"')}) | add // {}) as $by_id
		| map(select(.name == $tool))
		| map({input: .input, text: ($by_id[.id] // "")})
	' "$uses_file" 2> /dev/null || echo '[]'
}

# A tool result past Claude Code's output limit arrives as a pointer ("...
# Output has been saved to <path>", or for a large result Claude Code
# persists itself, "<persisted-output> … Full output saved to: <path>");
# the call's --spill-dir copied the
# file out. Rewrites each such result's content to the saved text (a
# content-block array is joined), leaving every other result as it was.
desk_resolve_spills() { # results.jsonl spill-dir
	local line text file saved
	while IFS= read -r line; do
		text="$(jq -r "$_DESK_JQ_RESULT_TEXT" <<< "$line" 2> /dev/null)"
		file="$(grep -oE 'saved to:? [^ ]+' <<< "$text" | head -n1 | sed -E 's/^saved to:? //; s/[.,;:)]*$//')"
		if [ -n "$file" ] && [ -f "$2/$(basename "$file")" ]; then
			saved="$(jq -r 'if type == "array" then [.[] | select(.type? == "text") | .text] | join("\n") else tojson end' \
				"$2/$(basename "$file")" 2> /dev/null)" || saved=""
			[ -n "$saved" ] || saved="$(cat "$2/$(basename "$file")")"
			# From a file, not --arg: a saved result can be past the argument limit.
			jq -c --rawfile t <(printf '%s' "$saved") '.content = $t | .is_error = false' <<< "$line"
		else
			printf '%s\n' "$line"
		fi
	done < "$1"
}
