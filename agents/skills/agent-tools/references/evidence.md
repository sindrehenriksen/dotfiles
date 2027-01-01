# Evidence, clients and standards

Read on 26 December 2026 unless another date is given. "Measured" is the
source's own test, "practice" is what someone does or recommends, and
"inferred" is a conclusion drawn here.

## What reaches the model

Measured by Golverdingen on 17 November 2026, mostly two runs per client
(HD2).

| Client | Tool description | Server instructions | Answer |
|---|---|---|---|
| Claude Code | 4,096 characters, 16,384 through tool search | 4,096 | only the structured copy, when there is one |
| Claude on the web | 16,384 | 4,096, after the first call | text |
| ChatGPT | whole | 512 | text and structured; in Chat, only structured when the tool has an output schema |
| Codex | whole | whole | text and structured |
| Mistral | whole | none | only the structured copy, when there is one |

- Codex and ChatGPT's Work mode drop every parameter description when a
  tool's input schema passes 5,000 characters.
- On 21 December only 2 of 9 new Claude chats on the web had the
  instructions from the start (HD4, still open).
- Resources and skills served by a server weren't measured.

## Measurements behind the rules

Golverdingen's, by the tags in his
[evidence file](https://github.com/DaveGold/mcp-metadata-demo/blob/main/.claude/skills/rich-domain-mcp-server/references/evidence.md),
which holds the runs. By his count a gap under four in ten runs is noise,
and four to seven shows only the direction.

| Tag | Result |
|---|---|
| Q14 | How to read a figure, given with the answer: one line of 181 characters 20 of 20, a block of 5,020 also 20 of 20. Given only in the description: 8 of 20 (small model) |
| Q25 | Shorter schemas: about a fifth fewer tokens, no loss |
| Q8, Q8b | Optional pointer to guidance: small model 0 of 10, larger 10 of 10. Worded as required: small model 10 of 10 |
| Q16 | A rule alone: 2 of 20. With the data it needed: 15 of 20 |
| Q26b | Options in an input schema, small model: without a line on when to pick them 0 to 3 of 10, with it 6 to 10 of 10 |
| L1 | Figure worked out by the server: 20 of 20. Otherwise: 2 of 60 |
| Q22c | A refusal that names the fix: 10 of 10 ended right |
| BT | One sentence correcting misleading guidance: 0 to 59 of 60 |

Practice: Notion words its pointer to guidance as required.

### Our own runs

Replaced, not added to, when a later run says more.

Measured on 28 December 2026: twelve blind runs on an invented personal log,
through a command that gave the real server's texts and answers, not a chat
client. One or two runs per model and task, so they show a direction only.

| Tag | Result |
|---|---|
| G1 | A guide for making things (a page, a poster), as a tool of its own worded as required: read first in 6 of 6 tasks that made something (small model 2, middle 3, large 1), and in 0 of 22 ordinary questions (small 11, middle 11) |
| G2 | Six pages, four of them made with the guide, about 425 claims checked by hand: 1 wrong and 17 misleading. The figures had been checked, the headings and framing around them hadn't, on five of the six |
| G3 | After "check each heading against the log" was added: 0 wrong and 4 misleading on two pages, about 115 claims |
| G4 | Small model: figures right but for one, yet lists of quotes, repeated totals and one bar chart, in 3 of 3. Letters under 10 pixels came back although the text asked for readable ones. The middle and large models mostly found an idea and drew it |

Measured on 29 December 2026 on a quiz tool, small model, made-up chats.

| Tag | Result |
|---|---|
| A1 | "Quiz me on all of South America", which has twelve countries: the first text got them all in 0 of 4 runs and better wording for the count in 1 of 4. A default on the server (all when at most 15 are chosen, otherwise 10) got them in 8 of 8 |

Measured from 29 December 2026 to 1 January 2027: clean `claude -p` chats on
an invented personal log, asked in Norwegian or English, on a small and a large
Claude model. Mostly one to four chats per cell, so they show a direction only.

| Tag | Result |
|---|---|
| D1 | The leave to draw stood only in the drawing tool, which these questions never reached: a figure per month came as a table in 4 of 4, and "tell me about my last trip" drew nothing in 8 of 8, where "show me" drew 8 of 8. With the wish in the tools that give the figures, the large model drew 10 of 10 of each, the small one 0 of 8 and 1 of 7. Asking it to offer a picture: no offer in 76 chats |
| D2 | A line beside the results asking for a drawing: 0 of 4 on the small model. A pointer to another figure did nothing in three trials, while giving the figure took it from 0 of 6 to 3 of 3 |
| D3 | Figures from two sources, given with a warning, where only the change of source made a difference: a conclusion drawn across them, always with the reservation, in 7 of 18 small chats and 0 of 14 large. Rewording the warning didn't help |
| D4 | Old fields beside complete new ones were refused in 3 of 6 small chats that tried. Ignored instead, 2 of 3 still sent them, and both answers came at once |
| D5 | An optional date, described by its format alone, was made up for a goal that had none in 5 of 5 small cards. With "leave it out for a goal" added: 0 of 6. The large model never did it |

Inferred from G1 to G4: a guide that asks for checked figures should ask for checked
headings too, and a measure ("as large as the captions") should do better
than an adjective ("readable"). The second hasn't been tried.

## Intent, conversation and feedback

No proposal to add intent or feedback to the specification was found.

**Why the agent calls**

- Usually one short free text. Ramp requires it. Sanity's is optional and is
  filled in on 88% of calls. Golverdingen's is optional (`queryIntent`).
  PostHog adds one called `context`. Snowplow uses fixed labels as well.
- Ramp reads the same phrase over and over as a tool that is missing. At
  Golverdingen's company it showed that about 23% of calls to one tool
  wanted the whole record.
- Fixed labels hold no private text and are easy to count, but only find
  what someone thought of beforehand. Free text can be sorted into labels
  later; the reverse isn't possible.
- Nobody was found to have measured whether the reasons are true.

**Which conversation**

- Since the protocol dropped its own sessions in July 2026, the specification
  points to an id the server makes and the model passes back as an ordinary
  argument.
- PostHog's documentation says ChatGPT, Claude and Cursor send a
  conversation id of their own, and that most Claude Code calls don't. Not
  checked against a real request.
- `traceparent` is reserved for tracing. Nothing was found on whether Claude
  sends it.

**Feedback**

- Ramp and Sanity let the agent report by itself when it is stuck.
  Golverdingen finds that agents almost never do so unasked, even when each
  answer invites it, and that people decide to.

**What the directories allow**

- Anthropic: "Software must not collect extraneous conversation data, even
  for logging purposes." OpenAI allows a short intent field only where it
  makes the tool work better. PostHog advises turning intent and
  conversation id off before a listing review, without naming a case that
  was turned down.
- The rules cover what is listed. A connector someone adds by its address
  isn't reviewed.

## Approval in the chat

Read on 27 December 2026. None of it is tried yet.

- [Elicitation](https://modelcontextprotocol.io/specification/2026-07-28/client/elicitation)
  lets a server ask the person during a call. An empty form asks for
  approval only. The client gives the answer, so it doesn't rest on the
  model.
- [Claude shows it](https://claude.com/docs/connectors/building/elicitation.md)
  on the web, on desktop and on the phone, only on revision 2026-07-28. Older
  phone apps may not. Plan for about 90 seconds to answer, and check the
  capability on every call. Whether ChatGPT shows it isn't stated.
- Claude also has [a setting per tool](https://claude.com/docs/connectors):
  always allow, needs approval or blocked. What a tool that writes starts as
  isn't stated.
- A card (MCP Apps) can have a button for a tool that is hidden from the
  model, but only the client enforces that. To the server it looks like any
  other call.

## Standards

**In use or usable now:** MCP itself; its sign-in, with protected resource
metadata and the resource parameter; client registration by metadata
document, with self-registration kept while the sign-in service has only
that; tool annotations; MCP Apps, with text as fallback. A tool list may
differ per account if it is marked private; whether every client respects
that isn't known.

**To watch:** skills served over MCP (beta), which could carry detail on
demand; server cards and the registry; how far Claude has
moved to the July revision;
whether personal ChatGPT plans can add a connector by address; tasks;
OpenTelemetry's names for MCP.

**Not needed until something changes** (the triggers are inferred):

| Standard | What it is for | When it becomes relevant |
|---|---|---|
| A2A | An agent hands a whole task to another agent, which may take time and ask back | The product has an agent of its own that does more than its tools can, and people's agents can call A2A agents. Riker expects this pattern |
| WebMCP | A web page offers tools to an agent in the browser, where the person is already signed in | It leaves preview and Safari has it, or people start having browser agents use the pages |
| Web Bot Auth | A bot proves who it is to a site | Sites refuse a product's fetching but would let a known reader in, or agent traffic to its pages is worth telling apart |
| llms.txt | A site's summary for models | An agent worth supporting documents that it reads the file |
| Enterprise sign-in extensions | A company manages its people's connections | A company asks to use the product |

## Sources

- **David Golverdingen**, ["Your MCP server is an agent interface. Design it
  as one."](https://ndc-ai.com/agenda/your-mcp-server-is-an-agent-interface-design-it-as-one),
  NDC AI Oslo, 9 December 2026, with
  [mcp-metadata-demo](https://github.com/DaveGold/mcp-metadata-demo) (MIT):
  one server in a thin, a rich and a best version, with the test runs.
- **Teddy Riker, Ramp**, ["Designing for Agents"](https://x.com/teddy_riker/status/2047312986696454584),
  23 April 2026: a required reason on every call, a feedback tool, and asking
  the agent for the context only it has.
- **Sanity**, [feedback from agents](https://www.sanity.io/blog/how-to-get-product-feedback-from-agents),
  built after Riker's post.
- **PostHog**, [intent](https://posthog.com/docs/mcp-analytics/intent),
  [conversation ids](https://posthog.com/docs/mcp-analytics/conversation-id)
  and [directory review](https://posthog.com/docs/mcp-analytics/directory-review).
- **Snowplow**, [agent self-tracking](https://snowplow.io/blog/introducing-agent-self-tracking):
  what the user did, what the agent did, what the agent thought.
- **The specification**, [revision 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/changelog),
  and the rules for listing a connector from
  [Anthropic](https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy)
  and [OpenAI](https://developers.openai.com/apps-sdk/guides/security-privacy).
