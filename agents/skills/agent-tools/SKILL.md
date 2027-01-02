---
name: agent-tools
description: 'Designing and testing an MCP server, or other tools that agents outside our control use: descriptions, answers, refusals, what reaches which client, intent and feedback, access rules, the test layers. USE FOR: building, changing, reviewing or testing an MCP server, a connector or its tool texts. DO NOT USE FOR: using or installing an MCP server, prompts for a model we run ourselves, API reference for a model vendor (claude-api).'
---

# Tools for other people's agents

**Expect these rules to change.** Facts about clients and standards were read
on 26 December 2026 and go stale. Most measurements are one author's, in one
domain, mostly on Claude models. Tags such as (Q16) point to
[references/evidence.md](references/evidence.md). Read it before choosing an
answer's format or a standard, supporting a client, adding intent or feedback,
or listing in a directory.

**A new learning changes the rule it is about,** here, with the reason in a
few words. The evidence file holds only what a rule rests on and can't show by
itself: a client's limits, a measurement and how much it rests on. A newer
result replaces the older one there, and git keeps the history.
Product-specific findings go in that product's docs.

## Descriptions

- **Say when to use the tool and what it doesn't have.** Options without a
  line on when to pick them were seldom picked (Q26b).
- **Keep them short.** Shorter schemas saved about a fifth of the tokens with
  no loss (Q25).
- **Under 4,096 characters, input schema under 5,000,** held by a test. Past
  that, some clients cut the text or drop every parameter description.
- **Nothing important only in the server instructions.** Some clients never
  pass them on. Put what matters most in the first 512 characters.
- **An optional field says when to leave it out,** and not only what it looks
  like. A small model otherwise fills it in with something made up (D5).
- **A guide tool is for something large and rare, worded as required.** A
  small model followed an optional pointer 0 times of 10, a required one 10
  of 10 (Q8, Q8b), and it stayed unread for ordinary questions (G1).
- **A wish about the answer's form stands in the tool the question leads to,**
  and not only in the tool that draws. Ask there for a picture of anything
  over time, also when nobody asked for one. That worked on a large model and
  not on a small one, and asking it to offer a picture did nothing (D1).

## Answers and refusals

- **What is needed to read an answer comes with it.** One line of 181
  characters there did as well as a block of 5,020, and better than the same
  text in the description (Q14). A rule alone gave 2 of 20 right; with the
  data it needed, 15 of 20 (Q16).
- **A rule on how to use an answer that the description doesn't get followed
  goes beside the results too.** A small model made up links in 4 of 80
  answers with the rule in the description alone, and in none of 80 with a
  line beside the passages as well.
  Such a line steers what is said. It seldom gets a small model to call
  another tool, so give the data instead of a pointer to it (D2).
- **Say where to stop, and not only what to avoid.** Told not to fill in from
  general knowledge, a large model still did. Told to stop where the source
  stops, it did better (nine questions).
- **Our own assistant and other people's agents share the rules.** Where both
  answer from the same source, the rules on using it are written once and put
  in both places: the prompt for ours, the tools for theirs. Written twice,
  they drift apart.
- **The server works out figures and gives the unit.** Models left to do it
  got 2 of 60 right, against 20 of 20 (L1).
- **What comes out the same way every time is made by a script on the
  server,** such as a page with a map, and not written out by the model. The
  model writes what differs: the words, and which parts to show. A page of
  66 KB would take a model an estimated three and a half minutes to write.
- **A default that rests on what only the server knows is set by the
  server,** and not left to the model through better wording. How many items
  a choice holds is one: a small model then took all of them in 8 of 8 runs,
  against 1 of 4 with the wording alone (A1).
- **Missing data is said to be missing,** never returned as zero.
- **Give figures that might not be comparable, each with its source,** and say
  why they might not be. The agent and the person decide what to make of them.
  A small model often draws the conclusion anyway, with the reservation beside
  it (D3).
- **A shortened list says how much there is,** and gives the highest of the
  whole. A small model took the part for the whole.
- **After a drawing, say whether it was drawn, can't be, or can't be known,**
  since the model doesn't see it. Ask for a small table in the last case.
- **A refusal says how to put the call right** (10 of 10, Q22c).
- **Ignore an extra field that changes nothing, and say in the answer what was
  used.** Small models keep sending them whatever the schema says (D4). Refuse
  one where ignoring it would change the answer.
- **Answer in text.** Some clients show the model only the structured copy
  when there is one, so a partial copy hides the rest.
- **Guidance on making something is general,** with the special case as an
  example. It gives a good start, and the person's own wishes win over it.
  It asks for headings and framing to be checked as well as figures, since
  that is where most of the errors were (G2, G3).
- **A tool that makes things comes with a way to see what the person already
  has.** The agent looks there first, and builds on what is close or says that
  it exists. It makes a new one when nothing is close, or when changing the
  old one would be more work or spoil it.
- **Check guidance like code.** A wrong line is worse than none. Correcting a
  plausible but misleading one took a case from 0 to 59 of 60 (BT).
  That includes what it promises of the product: name what can't be done, or
  a model will suggest it.

## Access is enforced below the model

A model can be talked into any call.

- The server acts with the person's own token, holds no key that reaches
  further, and no tool takes a user id.
- Put access rules in the database where practical, so they hold when our
  code has a fault.
- A read-only mark on a tool stops nobody. The server or database refuses the
  write.
- Let the person choose, per kind of change, whether it is off, asked about or
  made without asking. The server asks in the chat where the client can show
  it, instead of trusting the model to. Changes are listed and can be undone.
- **A request is the yes.** What the person asked for, can see and can take
  back is done in one call, and the answer says what was done. A draft step
  that waits for the model to report a yes protects little, and one of ours
  made a person ask three times. Before removing such a step, test what it
  kept harmless.
- **What the person has let the agent read, the agent may use for whatever
  they ask.** The texts don't ban topics or keep a list of things to leave
  out. When something is to be shared, they have the agent say what in it is
  personal, and the person decides.
- A tool hidden from an account is also refused for it, since a client may
  hold an old or shared list.
- Text written by others comes back in named fields, marked as quoted data.
  That lowers the risk of planted instructions but doesn't remove it.

## Intent, conversation and feedback

Intent and feedback are vendor habits, outside the specification.

- **Intent** is one optional short free text. It shows patterns, such as a
  missing tool. Whether the reasons are true is unmeasured.
- **Conversation id:** the client's own if it sends one, otherwise one the
  server makes and the model passes back. A missing one never stops a call.
- **Feedback** is its own tool with one required text, sent when the person
  asks for it, or says yes to the agent's own idea. Don't count on agents
  using it unasked.
- **Collect little.** Directories restrict conversation data and intent
  fields, so read their rules before asking for a listing.

## Testing

How to test anything with a model in it is in `execution`, "Verifying
model-shaped work", and in the `team` skill's `roles/ai-engineer.md`: one run
is weak evidence, repeat the few cases in question instead of running
everything once, read the answers and not only the scores. It holds here too.
How many questions, runs and models follows from what the test has to settle
and what a mistake would cost. A quick look may need a run or two, while
telling two texts apart takes enough repeats that the gap is clearly larger
than the spread. A workspace may have its own names for how far a run reaches;
use them.

What is particular to tools is that somebody else's model and client read the
texts:

| Layer | When | What |
|---|---|---|
| 1. No model | Every change | Another person's data can't be reached, whatever a call asks for. Then lengths, schemas, that no rule sits only in the server instructions, and what each kind of account sees and stores |
| 2. Model matrix | A text the model reads changes, or a new model comes out | Old texts against new on made-up data, on models of different sizes, since small ones fail where large ones hide the fault. Graded by rule where the answer is a figure or a tool choice |
| 3. A stand-in client | Something drawn in the chat, or how it is sent, changes | A small page that follows the open standard, with no account and no model: the drawing at phone and desktop width, light and dark, each press, and a client that can't draw or says nothing about it |
| 4. The real client | Before it is named as supported, and when it changes | Sign-in, what reaches the model, a question of each kind, a refusal, feedback, and one drawing |

Test in the lowest layer that can show the fault. The first three hold for
every assistant, so the fourth is one short pass per client, with an account
made for tests, and covers only what is that client's own.

**Ask what a person would ask, in their language, and vary the verb.** With
the same texts, "show me" drew 8 of 8 trips and "tell me about" 0 of 8 (D1).
Open every drawing and page at phone width.

In layer 2 a Claude run can stand in for the person's assistant. It gets the
tools under test and otherwise what an ordinary user's assistant would have:
none of our own instructions, skills or repo access, since those answer
questions the tools should have answered. A subagent always carries them, so
a clean run is a short `claude -p` with them switched off. Such runs need no
go of their own, as long as they use made-up data and end when they have
answered. Anything beyond the tools is put there on purpose and named in the
result, such as a few unrelated tools, skills and instructions, to see that
it still picks ours when they fit.

Layer 2 includes conversations where a later question builds on an earlier
answer. A few long ones, run seldom, mix in unrelated talk, calls to unrelated
tools and gradual shifts of topic, to check that our tools are used when
relevant and left alone otherwise. Keeping a very long conversation in shape
is their agent's job.

Count calls from the server's log. **Know what a call costs before others
connect,** not only how many there are: log its time and size from the start,
and work out a cost per person when the server is opened to others, or as soon
as a call runs a paid model or service.

What to accept depends on the kind of failure:

- **Not up to the model:** reaching another person's data.
- **Never, on any model:** a change nobody asked for, feedback sent without a
  request or a yes.
- **Rare on every model:** an invented or recalculated figure, missing data
  told as zero.
- **May be worse on a small model:** the shortest way to the answer, the
  number of calls, a good reason in the intent field.

When the small model fails, look first for something missing in a description
or an answer, which was the cause of most failures in the tests cited.
