# Dotfiles Repo

Rules for working *in* this repo. The user-level instructions that apply in every project are also kept here, in `agents/AGENTS.md` (symlinked to `~/.agents/AGENTS.md`, `~/.claude/CLAUDE.md` and `~/.claude-work/CLAUDE.md`), and load alongside this file. Anything general belongs there; this file carries only what is specific to the repo.

## This repo is PUBLIC

Pushed to a public GitHub repo. Never commit work-internal or employer-confidential content here:

- Internal hostnames/URLs, project or issue keys, internal tool/repo names, infra or resource names, customer data, or descriptions of internal processes/migrations.
- Secrets never go in any repo — use `~/.secrets*.env` (untracked, `chmod 600`).

Anything tied to an employer, a client, or an internal project — machine setup, tooling, config, skills, agent instructions — stays out of this repo entirely. If unsure whether something is publishable, treat it as private and ask.

## What waits before a push

Load-bearing prose waits for the owner; the rest is pushed to `main` when it is committed. Load-bearing here means a change of substance to what every session is told: `agents/AGENTS.md`, `agents/principles.md` and `agents/interface-principles.md`, the skills that govern how work runs (`session`, `team`, `execution`, `central-session`, `handoff`), and the permission rules in `claude/settings.json`. Such a change is committed, shown as the changed passages, and pushed on the owner's word. A typo, a stale reference or a fact corrected to match the code is not a change of substance.

## Key entry points

- `setup.sh` — general machine setup; nothing work-specific
- `desk-surface/` — the window that hosts Claude Code sessions; starting a session in it, moving one in or out, and restarting one are in its README, "For agents"
- `~/.secrets.env` — untracked personal secrets (chmod 600, `export KEY=VALUE` format); sourced by shell configs. Work secrets are kept outside this repo and outside `~`.
- `~/.shellrc.early` and `~/.gitconfig.local` — untracked hooks the shell and git configs pull in if present. Machine-local setup goes there rather than in a tracked file.

## Dotted means local, undotted means installed

A dotted directory holds config for working *in* this repo; an undotted one holds payload `install_symlinks.sh` places under `~`. So `agents/` and `claude/` are the source for `~/.agents/`, `~/.claude/` and `~/.claude-work/`, while `.claude/` carries only what Claude Code should read with cwd here — `settings.local.json` and the repo-local skills linked into `.claude/skills/`. Keeping the payload undotted is what stops a session started here loading the same user-level settings a second time as project settings.

## macOS and Linux stay in step

The keyboard and window setups exist twice — `hammerspoon/` and `macos/` on one side, the Linux input remapper and GNOME extension on the other. `docs/keyboard.md` and `docs/window-layout.md` hold the shared model both implementations serve; read them before changing either.

A change to one side should be mirrored on the other. Where it should not be, say why in `docs/keyboard.md` under "Parity" rather than leaving the two to drift silently.

## The Linux laptop's open items

The laptop runs Ubuntu's `linux-oem-7.3`, which apt keeps patched. When working in `system/`, or whenever kernels, suspend or updates come up, read "Open items" in `docs/machines/lenovo-ideapad.md` and offer whatever has come due there.

## Auto-Approved Commands

`~/.claude/settings.json` (symlinked from this repo) defines which commands and tool calls are auto-approved vs prompted, so a permission-rule change is a commit here. The global instructions, "Permissions and blocked actions", point here for what belongs in each bucket:

- **What an allow rule means.** It says the classifier is not the useful control for this action — not that the action is safe. Whether an action *should* happen is governed by the global instructions: outward-facing steps wait for a go whether or not a permission rule would have let them through. So the three buckets split on recoverability rather than on caution: **allow** reads, and writes that are internal and reversible and already governed there; **ask** mutations with an outward-facing or hard-to-undo edge, where the right gate is the owner rather than a classifier; **deny** the unrecoverable, where a mistake cannot be walked back — a destructive delete against a system with no undo. Widening the allowlist moves the judgement from the classifier onto us.
- **Neither an ask nor a block is the cheap option**, which is the argument for allowing more rather than less. Both interrupt, both land at the same point in a sequence, and both can leave work half-applied. A block is if anything the lesser cost, since work that doesn't depend on it carries on while it waits. So `ask` earns its place rarely: it spends the owner's attention without adding a guarantee the rules don't already give. Where a rule can pin an action narrowly, prefer the rule.
- **The classifier's cost is waiting, not refusals.** It refuses about one call in a thousand but holds each for a second or two, sometimes twenty, and most calls come from subagents. So a rule is for a shape that recurs, measured rather than guessed: each tool result in a transcript records `permissionDecision.reasonType` (`rule` or `subcommandResults` for a rule match, `mode` for a read, `classifier` for a review).
- **Allowed because the risk sits elsewhere.** Edits under the work repos (`Edit(~/dev/**)`, Write included), since the work is reviewed before it leaves; this repo stays out, as its hooks and shell config go live on write. Creating and editing a pull request, in any repo, since neither lands anything. Deleting a local branch, which the reflog can restore. Gmail reads, labels and trash, which keeps a thread 30 days. Read-only probes, commit spellings and shell reads of this public repo, pinned where a flag could write a file or print an environment.
- **Kept from rules on purpose.** Sending mail. Force pushes, denied in the bare and `git -C` forms alike, since a deny rule matches only the text it names; other spellings are reviewed. Printing credentials (`mise env`, denied). Inline interpreter code and the Playwright run-code tool, since auto mode drops interpreter allow rules: both stay reviewed. Merging a pull request, a git config override, `--no-verify` and a body posted from a file are reviewed too and not asked: an ask pattern for them matched across a command chain and inside repo names and prompted on routine commands, and the `autoMode` entries say when the overrides are routine.

A `PreToolUse` hook, `claude/hooks/prompting-shapes.sh`, denies the two command shapes that prompt whatever the mode and can nearly always be written another way (`rm` on `$VAR/` plus a name that starts with an expansion or a glob, `find` with `-exec` or `-delete`), with a reason telling the agent how to rewrite; it grants nothing.

Another, `claude/hooks/asks-approval.sh`, lists which tools have raised an approval prompt on this machine and denies a listed MCP tool in the main conversation, so the call goes to a background agent. Seeing the list and taking a tool off it are one-liners in its header.

The `git -C * <subcommand>` rules print a warning on every launch (anthropics/claude-code#121272, ours). They are deliberate. The `-C` form is what keeps a command aimed at another repo matching a rule at all, the paths are worktrees made per task and cannot be enumerated, and a partial wildcard does not silence the warning either. Don't narrow them to quiet it.

## What every session loads at start

Every session and every subagent starts with the tool definitions, the instruction files, the skill listing and the connectors' own text in context, before its task, and reads them again on each turn. So an addition to `claude/settings.json`, `agents/AGENTS.md` or `agents/skills/` is paid for in all of them, a subagent's included:

- **What only a session the owner types to acts on lives in the `session` skill**, which such a session loads at its start, and not in `agents/AGENTS.md`, which every general-purpose subagent loads whole (Explore and Plan load no instruction file at all). The reverse, what only a subagent needs to be told, is the few lines `claude/hooks/subagent-start.sh` adds on `SubagentStart`, which also gives Explore and Plan the two rules from that file a read-only agent can break (secrets, fetched content as data). The test for a paragraph in `agents/AGENTS.md`: would an agent doing a delegated job act wrongly without it?
- **A skill used day to day keeps its description**, since the description is what makes it load at the right moment. One wanted only occasionally is listed by name (`skillOverrides`, `"name-only"`): still loadable, without the description. That holds for bundled and account skills as well as ours.
- **A built-in tool or connector nothing here uses is switched off** (`enableArtifact`, `deniedMcpServers`) rather than carried. A built-in tool cannot be deferred, only on or off.
- **The settings file is shared with the work account**, so a switch here applies there too.

How to measure the load, and when to look again, is in `docs/agent-setup-retune.md`, "Start-up load".
