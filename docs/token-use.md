# What this set-up does to use fewer tokens

Wasted tokens cost money and time, and they cost quality too: the model
reads the noise along with the signal. The mechanisms below are Claude
Code specific in their settings, but most of the reasoning carries to
other agent harnesses. Entries are ordered by how much they save, largest
first. Where a figure was measured it lives in
[`agent-setup-retune.md`](agent-setup-retune.md) and is pointed at, not
restated; "not measured" means only the mechanism is in place. Start any
review of your own set-up with `/usage`, which breaks usage down by skill,
subagent and connector, and `/context`, which shows what fills the window.

## 1. Model and effort chosen per spawn

- **What.** Every subagent names its model, and its effort where it
  applies; nothing inherits the session's. The test is whether something
  other than a model can check the output: gate-checked mechanical work and
  quote-and-link lookups go to the cheapest tier, standard implementation
  to the middle one, and the strongest runs sessions and judgement nothing
  mechanical checks. Effort follows the job: a well-specified job that
  still needs a strong subagent runs at medium, judgement-heavy or open
  work keeps the session's level.
- **Where.** `agents/skills/execution/SKILL.md`, "Model and effort
  choice"; saved per-model levels in `claude/settings.json`
  (`modelSettings`); scheduled calls name theirs too (`docs/desk.md`,
  "Every call names its model").
- **Why it saves.** Subagents are where usage goes, and an unnamed model
  is the session's, usually the dearest. Thinking tokens bill as output,
  so effort raised by habit, or inherited, is spend. Shares in
  `docs/agent-setup-retune.md`, "Fable 5.2 trial" (subagent against main
  loop, and the part of the strong tier's subagent cost spent on checkable
  work).
- **Trade-off.** A cheap tier on work nothing checks is a false saving: a
  wrong judgement costs a round trip and rework. Too low an effort on
  thin-but-on-track work shows as skipped steps; that is the cue to step up.
  The quality effect of the tier mapping was not measured.

## 2. No expensive agent waits

- **What.** A strong worker that must wait on CI, a deploy or a person
  commits, hands back its state, and a cheap watcher takes the wait. A
  worker paused past its cache with its state on disk is replaced by a
  fresh one briefed to that state.
- **Where.** `agents/skills/execution/SKILL.md`, "Delegate by default"
  ("A paused worker is not cheap to continue", "Waiting stays out of the
  threads the user talks to").
- **Why it saves.** A subagent's cache lives five minutes, so the first
  message after a pause re-sends the whole history as a cache write.
  Figures: `docs/agent-setup-retune.md`, "Fable 5.2 trial" (lapsed-cache
  rewrites, long-lived workers); the one-hour subagent cache that looks
  like the cure is weighed in "Start-up load" and left off.
- **Trade-off.** A fresh worker loses context a brief cannot carry, and
  every fresh spawn pays a new brief. Keep one whose history is short or
  whose context would not transfer.
- **In a round.** A facilitator waiting on its roles is the same cost:
  62% of what facilitators cost in five measured rounds was context
  rewritten after a wait. A small visible change needs no round, and a
  role never ends its turn on a background run
  (`agents/skills/team/SKILL.md`; figures and what each role earned:
  `docs/agent-setup-retune.md`, "What the team roles earn").

## 3. One-hour main cache, idle compaction, and quiet queues

- **What.** `promptCacheTtl: "1h"` pins the main conversation to the
  one-hour cache and `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS` (in `env`)
  lowers the idle-compaction threshold to 150k. An idle session then
  compacts shortly before its cache expires, so its next message sends a
  summary rather than the whole history. Messages between sessions are
  queued rather than sent, so a session with a cold cache is not woken for
  something that can wait.
- **Where.** `claude/settings.json` (`promptCacheTtl`, `env`);
  `agents/skills/handoff/SKILL.md`, "A compaction nobody prompted";
  `docs/desk.md`, "The session queue" and "Not waking a session whose
  cache is cold"; `claude/hooks/session-queue.sh`.
- **Why it saves.** Re-sending a lapsed main-session context is a large
  share of main-session cost (`docs/agent-setup-retune.md`, "Fable 5.2
  trial"). Idle compaction needs the one-hour cache; on a seat that is the
  default, and the pin matters once usage credits apply, when Claude Code
  otherwise drops to five minutes. Keep the one-hour default on a seat.
- **Trade-off.** A one-hour write costs more than a five-minute one, so on
  credits the pin loses on short bursts and wins on pauses of 5 to 60
  minutes. A compaction resumes from a summary, so load-bearing state
  belongs in a file (see entry 6). If the history is not needed, `/clear`
  is free.

## 4. Less loaded before the task

- **What.** The Artifact tool is off (`enableArtifact`), a connector
  nothing uses is denied (`deniedMcpServers`), and skills used only now
  and then are listed by name only (`skillOverrides`, `"name-only"`).
  What only the interactive session needs lives in a skill rather than the
  global instruction file; what only a subagent needs is a few lines a
  `SubagentStart` hook adds. Day-to-day skills keep their descriptions.
- **Where.** `claude/settings.json`; `AGENTS.md`, "What every session
  loads at start"; `claude/hooks/subagent-start.sh`; measurement in
  `docs/agent-setup-retune.md`, "Start-up load". Prompt suggestions are
  off too (`promptSuggestionEnabled`), see the end of "Where the usage
  went" there: a background request to the session's own model after every
  turn, estimated there, unused.
- **Why it saves.** Tool definitions, instruction files and the skill
  listing are re-sent on every turn of every session and subagent, so each
  item is paid many times over.
- **Trade-off.** A name-only skill is matched less reliably. A Claude Code
  update can add tools and skills unasked, so re-measure now and then.

## 5. Compaction that carries, at a 400k window

- **What.** `autoCompactWindow: 400000` caps the context a session grows
  to; 400k is now Claude Code's default on a seat, so keep it, and check
  `/autocompact`. Compaction is made to carry: hooks supply the handoff
  guidance before it and re-read the current state from disk after, and
  each long-running session keeps a notes or state file it reads first
  after a compaction.
- **Where.** `claude/settings.json` (`autoCompactWindow`);
  `claude/hooks/compact-handoff.sh`, `claude/hooks/compact-state.sh`;
  `agents/skills/handoff/SKILL.md`; `agents/skills/session/SKILL.md`,
  "Long-lived sessions".
- **Why it saves.** Every request re-sends the whole context, so a session
  that runs to 1M pays for up to 1M on every turn. Median context size:
  `docs/agent-setup-retune.md`, "Fable 5.2 trial". A compaction that
  loses nothing important is what makes the smaller window safe.
- **Trade-off.** More compactions, each a summary that can drop detail. A
  task that genuinely needs a huge working set can raise the window for
  one session (`claude --autocompact 1M`). Saving not measured.

## 6. Short instructions, short code, short docs

- **What.** Instruction files orient and point; detail lives where it is
  used (a skill, a nested file, a path-scoped rule). Verbosity counts as
  bloat alongside dead code and duplicated docs: code, comments and prose
  are no longer than needed, and a change gets its own cut and prose
  passes, which are allowed to delete.
- **Where.** `agents/AGENTS.md`, "Code Comments"; `agents/principles.md`,
  "Record a fact where it will be looked for";
  `agents/skills/execution/SKILL.md`, "Reviews" (the prose pass).
- **Why it saves.** Root instruction files load at session start and stay
  in every request; nested ones and skills load on demand. Prose and dead
  code cost again each time an agent reads them, and noise there is
  quality lost, not only tokens.
- **Trade-off.** A rule moved out of the root must be findable from where
  an agent would look: a pointer, not a copy. Not measured.

## 7. Cheap reading

- **What.** A `.ignore` keeps duplicate worktrees, dependencies, build
  output and bulk text out of every search, and a `PreToolUse` hook
  refuses to read a whole lockfile and points at `rg -n <pkg>` or the
  package manager. Agents read a line range or a search hit, and a long
  document by its headings first.
- **Where.** `.ignore` (generic entries; a repo or workspace adds its own,
  for example to exclude sibling worktrees); `ripgrep/ripgreprc`;
  `claude/hooks/lockfile-read.sh`; `agents/skills/execution/SKILL.md`
  ("Read the part you need"); `agents/AGENTS.md`, "Searching".
- **Why it saves.** What is read stays in the history and is re-sent on
  every later turn. The hook's header records the case that motivated it.
- **Trade-off.** An ignore list can hide the thing looked for:
  `rg --no-ignore` reaches it, with `-l` only near secrets.

## 8. Pacing the strongest model

- **What.** Where the strongest model has a weekly allowance of its own,
  the status line shows what is left of it, and `claude-usage-tally`
  reports where usage went, so work is paced against the allowance rather
  than discovering it empty.
- **Where.** `claude/statusline.sh`, `claude/usage-pace.sh`,
  `claude/claude-usage-tally`; `docs/agent-setup-retune.md`, "Where the
  usage went".
- **Why it saves.** It does not cut tokens; it keeps the scarce tier for
  the work that needs it (entry 1) and shows early when a tier mapping or
  cache setting is costing more than it should.
- **Trade-off.** The tooling is specific to one plan's limits; the
  principle of measuring before changing a tier or a cache setting travels.

## 9. Briefs, reports and forks

- **What.** One agent doing several related things rather than several
  doing one each, reports asked short and factual, and a fork (which
  copies the whole conversation) kept for work that continues the thread,
  never for a review.
- **Where.** `agents/skills/execution/SKILL.md`, "Delegate by default" and
  "Delegation prompts".
- **Why it saves.** Each spawn pays a brief in and a report out, the
  report is re-read on every later turn of the main conversation, and a
  fork's first request carries the parent's full history.
- **Trade-off.** A single agent given too much loses focus; split by what
  can be verified separately. Not measured.
