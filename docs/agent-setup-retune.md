# Re-tuning the agent setup for a new model

The delegation and model-tier rules in `agents/AGENTS.md` and the `execution`
and `team` skills were written against one model. When a new one arrives they
are hypotheses again. This is the method used the last time, so the next pass
starts from it rather than from scratch. What the set-up does to use
fewer tokens, one practice at a time, is in [`token-use.md`](token-use.md).

## Method

1. **Read the provider's guidance first**: the migration guide, the prompting
   guide, and any "when to use subagents" material. Treat it as hypotheses,
   not rules. It is written for a generic harness, and this setup differs on
   purpose: heavy briefs, keeping the owner's threads legible as the first
   reason to delegate, long-lived sessions, and review and team roles that
   mirror a human team.
2. **Measure from transcript metadata only**: model, token usage, CLI
   version, subagent count, type, requested model and effort, before against
   after the switch. No message text is read, so the numbers can be written
   down. [`claude/claude-usage-baseline`](../claude/claude-usage-baseline)
   does this: `--split` takes the switch date, `--root` each config dir's
   `projects/`, and `--json` keeps the full breakdown, which names local
   sessions and so stays out of any repo. Cache reads dominate total tokens,
   so output tokens are the better cost proxy once output is recorded; heed
   the script's warning about versions that did not record it. Transcripts
   are deleted after `cleanupPeriodDays` (120 in this repo's settings, shorter
   when unset), so a baseline expires: measure before the window you need
   ages out.
3. **Sample, extract, spot-check.** Take the heaviest sessions (the script
   lists them), about 20–40 subagents per session. Cheaper readers extract
   against a fixed rubric, and the main loop spot-checks their reports,
   because what to conclude is judgement. This step reads content, locally;
   only aggregate findings get recorded. The rubric:
   - the outcome per kind of delegation: used, fixed inline, sent back, redone;
   - each delegation against the provider's criteria (context bloat, parallel
     work, conflicting tools);
   - whether reviews changed the artifact;
   - which team roles changed the outcome;
   - how legible the owner's threads stayed;
   - the behaviours the provider's guide flags for the new model;
   - whether briefs carried the context needed, and whether they were bigger
     than their tasks;
   - where a lower-tier worker got stuck mid-task.
4. **Compare across the owner's own repos** in the same pass, since the
   instruction layers drift apart between re-tunes.
5. **Then edit.** The owner decides the rule changes; they go in as trimmed
   edits, followed by a neutral review.

**On release day**, before any of that, the places that name a model:

- the session default: `model` and the per-model `modelSettings` effort in
  `claude/settings.json` (a saved effort does not carry over to a new
  version), and `ANTHROPIC_DEFAULT_MODEL` in `.shellrc`, with the two lines
  below it that pin what `opus` and `sonnet` mean, while they are there;
- the tier rule in `execution`, "Model and effort choice";
- the price table in `claude/claude-usage-tally`;
- each work repo's own copy of the tier rule, and the model ids its CI and
  tests pin. Aliases (`opus`, `sonnet`, `haiku`) move by themselves, pinned
  ids do not.

**Why delegation stays the default.** The provider's
[when to fold subagents into your main agent loop](https://claude.com/resources/articles/building-agents-when-to-fold-subagents-into-your-main-agent-loop)
keeps a subagent only for context bloat, genuinely parallel work or
conflicting tools, and weighs cost and performance. This setup delegates by
default anyway, because legibility of the owner's threads comes first. It
meets the article by continuing long-lived workers by message rather than
spawning many fresh ones.

## Findings, October 2026

One sample, one owner, one switch. This time the readers judged rather than
extracted, and nobody spot-checked their reports, so these are leads for the
next pass, not settled facts.

- Long-lived workers continued by message kept the owner's threads cleanest.
- Fresh neutral reviews were the most consistently useful thing; most led to
  a real fix.
- Team-round roles usually changed the outcome.
- Lower-tier agents held up on well-specified work. The tier comparison is
  thin, because they were given different jobs.
- No path existed for a worker to ask a stronger model mid-task; one has been
  added.
- Briefs were often far bigger than their tasks, and brief errors came mostly
  from unverified facts copied forward from earlier reports.
- Waiting and polling leaked into user-facing threads.
- Self-forking agents raced each other.
- The numbers, all total tokens or counts, from `claude-usage-baseline --root
  ~/.claude/projects --root ~/.claude-work/projects --since 2026-09-01
  --until 2026-10-27 --split 2026-09-23`:
  - subagents used 1.8 times the main loop's total tokens before the switch,
    2.0 times after;
  - the lower tier's share of subagent total tokens rose from 13% to 34%;
  - 41–42% of subagents by count were started by other subagents, against
    33% over all retained history.
- Recording gap: subagent transcripts written by CLI versions 2.1.276 to
  2.1.306 (about 2026-09-18 to 2026-10-21) record about 10–113 output tokens
  per message, against about 370–2,140 for subagents outside that range and
  about 500–1,100 in main transcripts from the same versions (the script's
  `data_quality`). A one-off local check of content length confirmed the
  output went unrecorded rather than was produced less. Nothing recovers it,
  and the window straddles the switch, so subagent output is not compared
  across it here.
- Tiers, checked 2026-09-28: Opus 5.5 is better than Fable 5.1 across the
  board, faster and cheaper, so Opus-class is the strongest tier and Fable
  has no current use. Pricing, verified 2026-09-23: Fable 5.1 is 2.5x Opus
  5.5 on fresh input and output ($10/$50 against $4/$20 per MTok) and dearer
  on cache reads ($0.25 against $0.20). On a subscription the binding cost
  is the weekly allocation rather than the per-token price, and frontier
  models draw it faster and stop at half of it.
- Open: effort levels for subagents. None was ever set per call, so every
  subagent ran at the session's level; since then, well-specified jobs on the
  strong tier are asked for `medium` per call while judgement-heavy ones keep
  the session's, and the next run compares the two (the script splits tokens
  by requested effort). Also open: whether the provider's advisor tool earns a
  place.

## Fable 5.2 trial, 2026-11-16 to 2026-12-05

Fable 5.2 (released 2026-11-09) is, by the provider's account, above Opus
5.5 on almost every benchmark, and at a lower effort matches Opus's scores
for less per task, at twice the per-token price. Per MTok, read 2026-11-26:
Fable $8 in, $40 out, cache writes $10 for five minutes and $16 for an hour;
Opus $4, $20, $5 and $8; cache reads $0.20 on both. The trial made Fable the
strong tier at medium in sessions and strong-tier subagents, with Opus as the
fallback. It ran under rationing from 2026-11-22, after Fable's allowance ran
out despite two paid resets, so in practice it tested a split: Opus took most
builds and fix passes, Fable most reviews, critic walks and facilitation.

Findings, from this machine's transcripts at list price (a proxy for limit
draw, not a bill). Each account is used from one machine, so the local cost
share is close to the account's share:

- Per comparable task Fable cost 1.6 to 1.7 times Opus, at about half the
  turns: neutral and PR reviews median $2.74 and 14 turns (n=87) against
  $1.69 and 29 (n=64); critic walks $5.38 and 39 against $3.18 and 74;
  builds and fix passes $8.70 and 58 against $5.43 and 91. On the same
  tokens it cost 1.65 times Opus over the trial (1.50 to 1.80 by week), not
  2: 21% of Fable's cost was cache reads, priced the same on both.
- Cache writes were 56% of Fable's cost, and re-writing a context whose
  cache had lapsed was 26% of it (228 events, $455). In main sessions that
  was 33% of their cost (75 events, $216): a 300k to 530k context re-sent
  after a break of over an hour. Idle sessions now compact on their own
  (since early December), which addresses it. In subagents it was eighteen
  workers that lived over six hours: 41% of Fable's subagent cost, 43% of
  that in lapse rewrites. The one-hour subagent cache would still cost more
  overall (+11.5%), so it stays off.
- 40% of Fable's subagent cost ($443) went to builds, lookups and
  measurements, the work the rule sends lower.
- On the plan, one Fable allowance came to at most about $190 to $250 of
  this machine's Fable list cost on Max (week of 2026-11-20) and about $455
  on Ultra (week from 2026-12-04, from 24% in the first nine hours). The
  trial average of $92 a day exhausted it in 2 to 3 days and about 5. To
  last a week on Ultra, Fable has to stay under about $65 a day.
- The weighting of Fable's draw against its list-price cost is the open
  quantity. In the one window with both meters read and no reset (the first
  nine hours of the week from 2026-12-04), Fable was 83% of local list cost
  and about 92% of the meter's draw: the meter drew it at roughly 2.5 times
  its list-price share, with a wide margin (1.4 to 10, from whole-percent
  rounding alone). With the 1.65 list ratio, the same work on Fable drew the
  all-models limit about 2.3 to 4 times what it draws on Opus. The reading
  history kept beside the usage state (see "Where the usage went") is what
  narrows it.
- Not measured: quality (step 3 of the method was not run), and effort apart
  from model, since everything on Fable ran at medium.

The split that followed was the rule in `execution`, "Model and effort
choice", until 2026-12-22, when Opus 5.6 took over from Fable (commit
b7ed2a1): sessions, orchestrators, facilitators and judgement that finishes
within the sitting on Fable; what an automated gate checks on Sonnet or
Haiku; Opus only in between; no Opus or Fable worker waiting. To reproduce
the per-model, per-week cost table, run `claude-usage-tally --from
2026-11-16 --to 2026-12-05`, which prices every day and model at list price,
and add the days of each weekly window (`--since EPOCH` for one that does
not start at midnight); `claude-usage-baseline` gives the comparison below.
The lapse and subagent-class breakdowns came from one-off scripts that were
not kept.

Baseline for the next re-tune, Opus 5.5 period 2026-09-23 to 2026-11-16
(both config dirs): main loop about 580 output tokens per message, median
context 218k; subagents 5.2 times the main loop's total tokens (4.75 on
output), 84% Opus and 16% Sonnet by tokens, 44% started by another subagent,
35% of spawns inheriting the model. Targets after a week under the split:
Fable under about $65 a day of local list cost, lapse rewrites under 10% of
its cost, Fable workers over six hours near zero.

## Start-up load

What a subagent holds before its brief is paid for on every turn of every
subagent, so it is worth a look at each re-tune, and whenever a tool, a
connector or a batch of skills has been added (a Claude Code update can add
them unasked).

To measure: start a throwaway subagent on the cheapest model with a
one-line task, and read `cache_creation_input_tokens` on the first message
that has `usage` in its transcript
(`<config dir>/projects/<project>/<session>/subagents/agent-<id>.jsonl`).
That number is the load. The same file's first lines hold the parts
(instruction files, skill listing, tool definitions, listings), so their
sizes show where it goes. `AGENTS.md`, "What every session loads at start",
has the conventions that keep it down.

The number to compare the next measurement with: 27k tokens on 2026-11-16,
down from 44k. The largest parts, in order, were the tool definitions (one
unused built-in tool was about a quarter of the whole), the user instruction
file and the skill listing.

Two things found then about a long-lived subagent's cost:

- It compacts only when its window is nearly full, so in practice never,
  and the compaction hooks do fire for it.
- Its cache lasts five minutes by default. A message after a longer pause
  re-sends nearly the whole history as a cache write, with no compaction
  first.
- `subagentPromptCacheTtl: "1h"` in settings moves every subagent to the
  one-hour cache: each write costs more (reportedly 2x input against
  1.25x; not checked against the price list), and a write after a pause of
  5 to 60 minutes becomes a read. It pays when more than about 40% of
  cache writes follow such a pause. Estimated from the usage numbers in
  subagent transcripts, 2026-10-21 to 2026-11-16, it came out about 1%
  cheaper overall, within the estimate's error: 3% cheaper on Opus (46%
  of writes followed a pause), 17–27% dearer on Sonnet, Haiku and Fable
  (9–14%). So it is left off. Re-measure at a re-tune, since the answer
  turns on how many workers are long-lived. That estimate missed turns after
  a tool call longer than five minutes. With them counted, 2026-12-22 came
  out about 18% cheaper on subagents and four earlier December days 1–10%:
  81 such calls that day, nearly all waits on CI, against 0 to 5 on the
  others. The hook that starts a subagent now tells it to hand such a wait
  back; the setting is decided on a new measurement after that. A per-agent `cacheTtl` exists
  for custom agent types only, not the built-in one or a single call.

## Where the usage went

`claude-usage-tally [--from DATE] [--to DATE]` (local days, default the last
seven) reads every `~/.claude*/projects` and prints cost per day and model,
per session (main thread against subagents) and per subagent, plus the
three numbers below and the main loop's context size per turn. It prints
numbers and session titles, never message text. Cost is API list price (the
table at the top of the script, with the date it was read), used as a proxy
for how fast a subscription limit drains, not as a bill.

- **Subagent share**: the part of total cost spent in subagents. Large
  means delegation is where the limit goes, so look at their tier and
  how many there are before the main loop.
- **Strong-tier share per day**: how much of the cost went to the strong
  tier, which has a weekly limit of its own beside the all-models one. That
  limit is a separate meter on the provider's side, per account, which
  Claude Code does not hand the status line; `claude/model-usage.sh` reads
  it the way `/usage` does (the SDK's `get_usage` request, no model call).
  The display is off by default; `touch ~/.config/claude-model-limits` turns
  it on. Then the status line shows what is left of it beside the weekly figure, as
  `f:<left>%` for a model whose name starts with F. Where there is no recent
  reading it shows the share for the current weekly window instead, as
  `fs:<share>%`, from `claude-usage-tally --strong-share --since <epoch>`,
  which prints only that share. The tally takes about 30 seconds, so the
  status line reads `~/.local/state/claude/strong-share` and refreshes it
  in the background when it is over an hour old or the week has reset;
  nothing shows until the first refresh ends. Each fresh read also appends
  a line to `model-usage-<seat>.history.jsonl` beside the reading (every
  model's window and the all-models week), to calibrate how fast the
  strongest model's allowance draws against list-price cost.
- **What the share does not say.** The provider documents the strongest
  model's allowance as up to half of the weekly limit, and says its use
  also draws the all-models limit faster than other models
  ([Fable models on your plan](https://support.claude.com/en/articles/15424964-claude-fable-models-on-your-plan));
  the usage
  answer agrees on the half (`weekly_scoped_shares`, allowance 50% of the
  week). On 2026-12-04 that answer put the tier's use at 42% of the week
  with the week at 65% used, so about two thirds of the week's draw, while
  the local list-price share read 39%. So the local share understates the
  tier's draw on the limits. Each account is used from one machine, so the
  gap is the provider's weighting of the tier above list price, and its size
  is the open quantity: the clean window in the trial section gives about
  2.5 times, with a wide margin, and this comparison is less solid than it
  reads, since the plan changed and refills may have been used in the weeks
  it spans, with no date on disk. The direction holds. Don't rebuild a
  remaining figure from the share: read the meter.
- **Cold-wake cost**: cache writes on turns that start over five minutes
  after the agent's last turn ended, as a share of subagent cost, with
  the writes after a tool call that ran past five minutes on a line of
  their own. Together they are what a lapsed cache costs. The what-if
  reprices subagents on a one-hour cache (writes at the one-hour rate,
  both kinds of pause up to 60 minutes read instead of rewrite): a negative
  difference means `subagentPromptCacheTtl: "1h"` would pay.

Run it when usage is running out too fast, and before changing a tier or a
cache setting, so the change is judged on the numbers.

**Prompt suggestions are off** (`"promptSuggestionEnabled": false` in
`claude/settings.json`, which is JSON and takes no comment, hence the note
here). The greyed next-prompt suggestion in the input box is a background
request to the session's own model each time a turn ends, re-reading the
whole cached conversation, and they went unused. Estimated from the main
sessions' turn ends in the week of 2026-12-07 it cost at most 2.5% of total
list-price cost and 10% of the main sessions' own, about 90% of it on the
strong tier; the tally cannot see it, since the requests are not recorded
in transcripts.

## What the team roles earn, December 2026

A screen of five rounds run between 2 and 13 December 2026 (four on UI
work, one not; about $593 at list price; four of the five under one
lead), asking per role what it found, whether that changed what
shipped, and what it cost. "Changed" rests on hand-backs, not on
commits, and there was no control round, so this says where the cost
and the findings sat, not what the work would have been without the
roles.

| Role | Share of cost | What it changed |
| --- | --- | --- |
| Dev | 44% | the build |
| Facilitator (3 rounds) | 13% | settled about 15 points; key ones reversed on first sight of the shape in 2 of 3 rounds |
| Critic (4 rounds) | 10% | every defect it raised was fixed; in one round three that four reviewers had missed |
| Review | 9% | with the critic, 59 of 62 findings fixed in the two rounds where they were counted together |
| Designer (4 rounds) | 8% | the shapes built; one settled shape redrawn after first sight |
| PM, tech lead and other pre-build roles | 2% | about 6 of 8 points |
| Cold readers (3 rounds) | 1% | 2 of 5 points in one round; a point accepted as a loss there came back after shipping as a round of its own |

Considerations, as far as five rounds carry them:

- The roles that look at the result (critic, review) are where
  findings most reliably changed what shipped. They are the last to cut.
- The pre-build roles are cheap and move details, so cost is no reason
  to drop them.
- The facilitator is the dearest role after the dev, and 62% of its
  cost was context rewritten to cache after a wait on another role
  (`team`, `roles/facilitator.md`, and the floor for small changes in
  `team` answer part of that). Its "settled" did not hold against the
  first look at the shape in two rounds of three, which argues for
  showing the shape earlier, not for settling harder.
- That work without the roles goes worse is the claim this screen
  supports least: the two rounds run without a facilitator converged,
  and one non-UI round cannot carry it either way.
- A published benchmark of one process plugin on test-graded coding
  tasks (December 2026) had the strongest model solve fewer with it
  than without, at three times the cost. That is the gate-checked
  case, where `execution` already steps down; it does not measure
  work nothing mechanical checks.

Re-run the screen when a model generation changes or the round rules
do: the question each time is which role a newer model no longer
needs.

What the owner corrected, from a read of all 279 messages typed to one
product's lead sessions between 8 November and 15 December 2026: 107
corrections to UI work, 68 of them (64%) checkable before the shape
was shown and 12 a matter of taste. The most repeated one (too many
text styles or too much prose, 11 times) already had a written rule
and a critic told to count, which is why the fix is an output with a
limit that the lead reads (`team`, "A shape reaches the lead with its
checks attached") and not another instruction. Rounds and lead-run
work both produced corrections; the read cannot rank them.

How a round stays followable, and what was ruled out:

- The owner follows the lead thread at the level of direction and
  steps in mid-run when the direction looks wrong. So that thread
  carries decisions and results, and a round's traffic stays a level
  down.
- The lead running the roles itself was ruled out for that reason:
  every role report would land in the thread the owner reads, and
  redirecting would mean reading at that level. The facilitator layer
  stays, made cheaper (blocking waits, the floor for small changes).
- Reading only the closing reports was ruled out too: it gives up
  redirecting mid-run, and reports scroll away when several things
  run.
- Checks a role produces for the lead (style rows, the list of
  additions) ride in its hand-back, which the thread shows collapsed;
  the lead does not repeat them to the owner.
- One short direction note goes out as soon as a designer has a shape,
  before anything is settled, as the fixed moment to redirect (`team`,
  "What reaches the owner").
- Open: a scripted sequence in place of a facilitator that waits. Not
  built.
