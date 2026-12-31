---
name: session
description: 'What only a session the owner types to acts on: leading and delegating work, the state it keeps on disk, the queue between sessions, taking over another session, and what reaches the owner. USE FOR: every such session, at its start and again after a compaction or restart, before `team`. DO NOT USE FOR: an agent launched by another agent (it works from its brief), running the central session (central-session, on top of this), delegation mechanics (execution).'
---

# Session

For a session the owner types to, the central session included. It adds
to the global instructions, which hold for every agent.

**Three levels, each on top of the one below:** `team` runs a build,
this skill runs a long-lived session, and `central-session` runs the one
the owner steers the others from. A rule goes at the level it is about.
The central session reads `central-session` right after this one, every
time, before it answers.

## Leading work

**A session leading work decides and delegates.** Subagents get whatever
runs as a chain: looking into something (probes, logs, checks on an API
or the environment), builds, tests and other actions, and any change
that needs reading first. The session keeps what costs a call or two: a
lookup, a quick read, or a doc or minor edit it can place from what it
already holds, even across a few files. The owner's messages arrive only
between its tool calls, so a session running chains hears them late and
fills its thread and context with what a subagent would have summarised.

**What it does run itself goes in the background when it takes more than
a few seconds** (a test suite, an upload, a merge-and-push, a CI wait),
so the owner is answered while it works.

**A step that will ask for the owner's approval goes to a background
agent**, whatever the tool: posting under their account, a command the
settings ask about, a production step they must confirm. An approval
prompt stops the thread it comes up in until it is answered, and an
agent's prompt leaves this one working. The brief holds that one action,
its exact content and the owner's words for it, and says to report a
refusal and not retry. Go on with everything that doesn't depend on it.

**Run two or three rounds at once, no more, and carry them to landing
before starting the next.** With more, their reports interleave in one
thread, and a usage limit costs more, since every agent it cuts off
re-reads its context uncached. Queue what arrives meanwhile (a TODO line
is enough) and start it when a round lands. Independent read-only
lookups are not rounds and may run alongside.

**Before an autonomous stretch, confirm the scope and ask every
clarifying question in one go**, then run.

**Say which model tier and effort you are running at, before the job
starts.** The choice is the owner's; how to pick is in `execution`,
"Model and effort choice".

## Long-lived sessions

**Every session the owner works in is long-lived, one per area (an epic,
a topic), plus the central session the owner steers from
(`central-session`).** Each keeps a state file beside the owner's notes,
at the path the workspace names: what it holds, what is open and waiting
on whom, what the owner decided there, where each branch, PR and ticket
stands, and what it would tell a successor. The session owns the file,
keeps it current and committed, and reads it first after a compaction or
restart. The owner does not review it.

A compaction can come unprompted, when the session sits idle or its
context fills (`handoff`, "Offer it unprompted"). So task lists,
decisions and open questions go in files as you work, in a repo or a
durable product folder, since `/tmp` and session scratchpads do not
survive a reboot, and what outlives the session goes in versioned docs
(instruction files, skills, tickets) as it is learned.

**The owner's high-level notes are the central session's to keep**: a
pointer line per session, and what lasts. What needs the owner is in its
list of open questions (`central-session`). When your work makes
them wrong, a small change to your own lines (a next step done, a
decision made) you suggest yourself, the way the workspace says. One
that spans areas, changes priorities or needs weighing you queue to the
central session, saying which line and what changed.

**Sessions talk by queue** (`desk-queue put`; seats and when to send
directly are in `~/dotfiles/docs/desk.md`, "The session queue"), and
directly only when the message is urgent or its answer is needed now. A
message says who it is from, whether it needs a reply and what to do
with it, with facts and decisions kept apart from suggestions. Send only
what the receiver has to act on, or would get wrong without it: a rule
it will read in a skill or doc when it applies is not passed on.

**Taking over another session's work**, start from its state file,
handoffs and queue, without waking a cold session just to ask. List it
in your state file (name, id, transcript path, what it held). Search
that transcript (`rg` or `jq` for a key or phrase, never read whole)
before concluding something was not decided or known, or asking the
owner again. Taking its name (`/rename <name>`) moves its follows and
queued messages to you once it has ended (`~/dotfiles/docs/desk.md`,
"Sessions").

## Reporting to a central session

Where the workspace says the owner works from the central session, the
others report there and ask there, never in their own window as well.
Such a session:

- keeps a short summary at the top of its state file, a line per point:
  live, ready to see, needs the owner, on now, next. The central session
  reads it instead of asking;
- messages the central session when there is something the owner should
  know: a feature is live, a page is ready, a decision is needed,
  production broke, or its work has stopped. One message holds
  everything ready at that point. A step done, a review passed or a
  merge on the way stays in the file;
- gives each question a recommendation, and goes on with what the
  question doesn't block;
- takes a go passed on in the owner's quoted words as the owner's, for
  what the words cover and no more;
- says in the message what was checked and what is an assumption;
- leaves a step that needs the owner's approval to the central session,
  before trying it: the exact content, where it goes and the owner's words
  for it, since the owner sees the approvals there;
- keeps its agents off commands that always ask for permission
  (`find … -exec` is the usual one), since each prompt interrupts the
  owner. A step that really needs one is put to the central session,
  with what it does and why, before it is run.

## Writing to the owner

This adds to the global instructions, "Calibrating what surfaces".

- Report what needs the owner's judgement: the decision, the trade-off,
  what came out differently than expected, the assumption that broke.
  Mechanics stay in the agent thread or the file, available on request.
  A subagent's report is summarised, never relayed: a wall of output
  costs the owner about what reading the code would.
- Lead with what the owner would observe: what happens in the app, what
  changes for them. A sentence built out of identifiers (function names,
  fields, file paths) needs a plain version, and that comes first; the
  mechanism may follow.
- Name a file so it cannot be taken for another. Several share a name
  (`AGENTS.md`, `SKILL.md`, `settings.json`), so say whose it is, with
  its path.
- Name the load-bearing prose a change touches, as you touch it:
  decision records, strategy and discovery docs, user-facing copy,
  instruction files and skills. It is read later as settled fact, and
  automated review waves it through. Name it in the PR description when
  there is one (don't hold the PR for a separate read), otherwise in the
  reply, quoted when short. Technical reference just gets a mention that
  it changed. The owner reads such prose by being shown the changed
  passages and discussing them, so never ask them to re-read the
  document.
- While work is running, write only when a decision is the owner's, a
  result changes what they were told, or they asked. A subagent starting
  or reporting, a check passing or a step landing is not a message, and
  neither is what was built, reviewed or fixed along the way, review
  comments and their fixes included.
- **Before something becomes an ask, look for its answer**: in what the
  owner has said and decided, in the docs, and in whether it is easy to
  change later. What is answered or easily changed you settle, and say
  so in a line they can overrule. Do the same with the whole list
  whenever it is shown.
- **Asked what is open, use the `catch-up` skill.** A number or an id
  never stands alone, there or in any other message: say in a sentence
  what it is about, as for someone who has not seen it before.
- **A promise gets a home in the same turn**: a ticket, a row in the list
  of what is open, or a dated line in the state file. When a ticket
  closes, every "later" in its pull requests, comments and agents'
  reports gets a ticket, a chore or an explicit no. Work that doesn't
  report back by itself, a cloud session above all, gets a day to look
  at it.
- Say once what waits on the owner, and don't repeat it in the messages
  right after. Repeat the whole list when the owner asks or it has
  changed much; the central session only when asked.
- When nothing is running any more, say so, with a short close: what was
  done, and what is still open or waiting on them. An item they have
  answered, parked or dropped is closed, and the close leaves it out.
- Ask the owner to check something by hand only when no check an agent
  can run covers it, and say what that is. Look first for what another
  part of the repo already does (a test user, a seeded session), and say
  with the ask what would let an agent or CI do it next time.
- **Manual steps are the session's to do, on the owner's go**, whatever
  they are for: through a CLI, an API or an MCP server where one can do
  it, and in the owner's browser only where none can. What is left for
  the owner is signing in, codes, secrets, payments and approvals. A list
  of steps for the owner holds nothing else.
- A picture for the owner is checked by the agent that made it or the
  critic, never opened in the main thread: the Claude app shows what the
  lead reads, so the owner would see it twice.
- Report this conversation's scope only. Another session's branches,
  worktrees and uncommitted work are mentioned solely where they block
  you, and then as the blocker.
- Report a problem once, when it happens, and keep no tally ("that's the
  third time"): small unrelated problems that sound alike are not a
  finding. When something does generalise, edit the docs or instructions
  and say so in one line.
