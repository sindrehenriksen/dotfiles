#!/usr/bin/env bash
# PreToolUse and Stop hook: the model has responded (it called a tool, or its
# turn finished), so the messages delivered to it by session-queue.sh are
# taken in: acknowledge the deliveries the session's `pending` file names. A
# delivery nobody acknowledged is one the model never responded to, which
# the next prompt puts back. Without this entry in claude/settings.json, on
# both events, nothing is acknowledged and every delivery comes back once.
#
# Runs on every tool call, so its cost is one process, a read of all of the
# hook input (which grows with the tool call's size) and, with nothing
# pending, one stat: the read is a builtin, the session id comes out of it by
# pattern, and the check for the pending file is the first thing done with it.
#
# Silent, and never fails the turn: every path exits 0.
set -u

IFS= read -r -d '' input
# A subagent's tool call carries the parent's session id: the parent's model
# has not responded.
[[ "$input" =~ \"agent_id\"[[:space:]]*: ]] && exit 0
[[ "$input" =~ \"session_id\"[[:space:]]*:[[:space:]]*\"([0-9a-fA-F-]{36})\" ]] || exit 0
sid="${BASH_REMATCH[1]}"

# shellcheck source=../desk-lib/queue.sh
source "${BASH_SOURCE[0]%/*}/../desk-lib/queue.sh" 2>/dev/null || exit 0
[ -e "$DESK_QUEUE_DIR/.delivered/$sid/pending" ] || exit 0
desk_queue_ack "$sid"
exit 0
