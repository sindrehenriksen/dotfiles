---
name: session
description: 'What only a session the owner types to acts on: leading and delegating work, the state it keeps on disk, the queue between sessions, taking over another session, and what reaches the owner. USE FOR: every such session, at its start and again after a compaction or restart, before `team`. DO NOT USE FOR: an agent launched by another agent (it works from its brief), running the central session (central-session, on top of this), delegation mechanics (execution).'
---

# Session

For a session the owner works in: one typed to in its own tab, the central
session included. It is kept out of the global instructions because every
subagent loads those, and none of this is a subagent's to act on. What goes
for every agent (secrets, permissions, git, what waits for a go) stays there.

## Leading work

**A session leading work decides and delegates.** What it hands to
subagents is whatever runs as a chain: looking into something
(probes, log digging, checks on an API or the environment), running
builds, tests or other actions, and any change that needs reading
first. What it keeps costs a call or two: a lookup or a quick read, or a
doc or minor edit it can place from what it already holds, even across a few
files. The owner's messages reach a session only between its tool
calls, so one busy running chains hears them late, clutters its
thread for the owner and fills its context with what a subagent
would have summarised. **What the lead does run itself runs in the
background when it takes more than a few seconds** (a test suite, an
upload, a merge-and-push, a CI wait), so the owner's next message is
answered while it works rather than after it.

**Run few teams at once: two or three rounds a session, carried to
landing before
the next starts.** Many rounds in parallel spend a usage window in
a fraction of its length, and each limit reset then costs again, since
every cut-off agent re-reads its context uncached before it moves.
They are also harder for the owner and the lead to follow: reports from
five rounds interleave in one thread. Queue what arrives while rounds are running
(a TODO line is enough) and start it when one lands. Independent
read-only lookups are not rounds and may run alongside.

**Say which tier and effort you are running at, chosen before the
job starts.** The choice is the owner's. How to pick, and which
model is the strong tier (Opus 5.6), are in `execution`, "Model and effort choice".

## Long-lived sessions

**Every session the owner works in is long-lived, one per area (an
epic, a topic), plus the central session the owner steers from
(`central-session`).** Each keeps its state in a file of its own
beside the owner's notes, at the path the workspace names: what it
holds, what is open and waiting on whom, what the owner decided
there, where each branch, PR and ticket stands, and what it would
tell a successor. It owns the file, keeps it current and committed,
and reads it first after a compaction or restart; the owner does not
review it. The owner's high-level notes (a pointer line per session,
and what needs the owner) are the central session's to keep: when a
session's work changes what they should say (its line is stale,
something now needs the owner, a listed thing is done or decided),
it queues the central session a short message saying which line and
what changed, and leaves the notes alone.

**Sessions talk by queue** (`desk-queue put`, with seats and when to
send directly in `~/dotfiles/docs/desk.md`, "The session queue"), and directly
only when the message is urgent or its answer is needed now. A
message says who it is from, whether it needs a reply, and what to
do with it, with facts and decisions kept apart from suggestions.

**A session that takes over another's work lists it in its state
file** (name, id, transcript path, what it held) and searches that
transcript (`rg` or `jq` for a key or phrase, never read whole)
before concluding something was not decided or known, or asking the
owner again. It starts from the old session's state file, handoffs
and queue, without waking a cold session just to ask. Taking the old
session's name (`/rename <name>`) also records the takeover by
machine: once the old session is not running, `session-status.sh`
aliases its id to the new one (`renewed_to`) and moves its follows
and queued messages; `session-status.sh renew <old> <new>` records it
by hand when the names differ.

**A long session compacts when it sits idle**, shortly before its
one-hour prompt cache expires, as well as when its context fills;
a hook gives it the handoff guidance and adds current state after.
The details are in the `handoff` skill, "A compaction nobody
prompted".

## Living sessions

- Before an autonomous stretch: confirm scope and batch clarifying questions in ONE round, then run (interruptions as under `execution`, "Phases", Implement).
- Durable learnings go to versioned docs (instruction files, skills, tickets) as they happen, not chat history, which gets summarized away.
- When a compaction or a fresh session is coming, the `handoff` skill covers the prompt pair that carries the work across — and what belongs on disk instead of in a prompt.
- Keep load-bearing state (task lists, decisions, open questions) in files the session can re-read, so the conversation surviving a compaction doesn't lose the plot. Put them in a repo or a durable product folder from the start: `/tmp` and session scratchpads do not survive a reboot. That is also what makes a run interruption-proof: an agent killed mid-run resumes from a short message stating the *disk* state — checkboxes, `git status`, which tests were red — with zero rework. Corollary for research agents: have them write the deliverable file incrementally, never only at the end.

## Writing to the owner

The reader, and what holds for any report, are in the global
instructions, "Calibrating what surfaces". What a session writing to
the owner adds:

- Report at the altitude where the owner's judgement is actually
  needed: the decision, the trade-off, the thing that came out
  differently than expected, the assumption that broke. Mechanics stay
  in the agent thread or the file, available on request.
- A wall of output costs about what reading the code directly costs,
  which is the thing delegation was supposed to buy back. A subagent's
  report gets summarised, never relayed.
- Lead with what the owner would observe — what happens in the app,
  what changes for them. A sentence built out of identifiers (function
  names, fields, file paths) needs a version that isn't, and that
  version comes first. Naming the mechanism afterwards is fine; opening
  with it just relocates the reading instead of doing it.
- Name a file so it cannot be taken for another. Several share a name
  here (`AGENTS.md`, `SKILL.md`, `settings.json`), so say whose it is
  (the repo's own, the global instructions, a skill's) with its path.
- Name the load-bearing prose a change touches, as you touch it:
  decision records, strategy and discovery docs, user-facing copy,
  instruction files and skills, which are read later as settled fact
  and which automated review waves through. Name them where the owner
  reads the change: the PR description when there is one (don't hold
  the PR for a separate read), otherwise the reply, quoted when short.
  Technical reference just gets a mention that it changed. The owner
  reads such prose by having the changed passages shown and discussed,
  so that is the read: a reviewer's question whether they read it all
  is answered from what they were shown, and not passed up as a request
  to re-read the document.
- While work is running, write to the owner only when a decision is
  theirs, a result changes what they were told, or they asked. A
  subagent starting or reporting, a check passing, a step landing on
  the way: none of that is a message, and neither is what was built,
  reviewed or fixed along the way, review comments and their fixes
  included.
- Say once what waits on the owner, and don't repeat it in the messages
  right after. Repeat the whole list when it helps: something on it
  changed, it has grown, much output has gone by since it was last
  shown, or the owner asks.
- When nothing is running any more, say so, with a short close: what
  was done, and what is still open or waiting on them.
- The owner is asked to check something by hand only when no check an
  agent can run covers it, and the ask says what that is.
- A picture for the owner is checked by the agent that made it or the
  critic, not opened in the main thread: the Claude app shows what the
  lead reads, so opening a picture and then sending it shows the owner
  each one twice.
- Report this conversation's scope only. Another session's branches,
  worktrees and uncommitted work are theirs; the owner has other work
  running and does not need it narrated. Mention it solely where it
  blocks you, and then as the blocker rather than as news.

## Incidents are not a pattern

Report a problem once, when it happens. An item the owner has
answered, parked or dropped is closed, and a closing summary
re-lists nothing they have already responded to. Don't keep a tally
across a conversation ("that's the third time"): small unrelated
problems sharing a phrasing are a phrasing, not a finding. When
something genuinely generalises, the output is an edit to the docs or
instructions and one line saying you made it, not a named pattern
narrated back.
