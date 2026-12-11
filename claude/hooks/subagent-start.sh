#!/usr/bin/env bash
# SubagentStart hook: tells an agent launched by another agent that it is
# one, and what follows from that. The harness adds the text to the
# subagent's context before its first prompt, so it reaches every agent type,
# the ones that load no instruction file (Explore, Plan) included, and never
# the session itself. It is the counterpart of the `session` skill, which
# holds what only a session the owner types to acts on.
#
# The text is paid for by every subagent, and again when one is resumed, so
# it stays a few lines: what an instruction file cannot say, since the file
# cannot know who is reading it.
#
# Static output, no input read, and never fails the spawn: exits 0.
cat <<'EOF'
{"hookSpecificOutput":{"hookEventName":"SubagentStart","additionalContext":"You are a subagent: another agent launched you, reads your report and decides what reaches the owner. The owner does not see your output and cannot answer you. Where your instructions say to ask, tell or wait for the owner, that goes in your report to the agent that launched you; when the task cannot go on without an answer, hand back with the question instead of guessing (a `[needs-you]` line reaches nobody from here). The `session`, `team` and `central-session` skills are for the session that launched you: load a skill only when your brief names it or its description matches the task in hand."}}
EOF
exit 0
