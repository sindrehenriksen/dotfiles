# TODO

Concrete remaining work. Ideas and future experiments live in `docs/ideas.md`.

## Window layout

Three-column layout (browser | terminals | nvim tabs) — design in `docs/window-layout.md`.

- [x] macOS: Hammerspoon config (`~/.hammerspoon/init.lua`, goes in this repo, symlinked) — replaces Divvy
- [ ] Linux: Tiling Shell GNOME extension (try first); Forge as fallback
- [x] Cross-window directional focus and swap on Dvorak home row (macOS: Hammerspoon; Linux: TBD in the GNOME extension)

## Agent CLIs

- [ ] Linux: gh comes from mise (`aqua:cli/cli`, machine-local `~/.config/mise/config.toml`), pinned at 2.103.2 on 2026-10-24, with `expiring_credentials` enabled (public preview): the token sits in plain text in `hosts.yml`, so a leaked copy should die within hours. The setting applies only to a new login, so the token there stays the old, non-expiring one until GitHub CLI is revoked under github.com/settings/applications and `gh auth login` is run again. Nothing here caches `gh auth token`, which is the one thing the switch breaks.
- [ ] Re-tune for Opus 5.5, what is still open. Method and findings are in `docs/agent-setup-retune.md`. Open: subagent effort levels, which were not measured — the move of well-specified Opus-class jobs to `medium` gets checked around mid-November 2026, comparing rework and tokens of medium against high subagent jobs with `claude/claude-usage-baseline`, which records effort per call; and whether the provider's advisor tool would earn its place beside the question path.
- [ ] Decide whether agent-workflow nvim keymaps are worth adding (`<leader>dv` for DiffviewOpen, etc.) or if the defaults are fine

## Verification

- [ ] Test native LSP in a real Python project (basedpyright: go-to-definition, completions, format-on-save)
- [ ] Test native LSP in a real TypeScript project (ts_ls)
- [ ] Verify true color + undercurl in Ghostty → Neovim (check `TERM`, inspect diagnostics underlines)
- [ ] Verify clipboard: yank in nvim → paste in browser; copy in one Ghostty tab → paste in another; OSC 52 over SSH

## Low priority

- [ ] Get a build with [#14691](https://github.com/ghostty-org/ghostty/pull/14691) (merged 2026-10-13), the likely fix for the hang where a display hot-plug leaves a window's renderer stuck in `CVDisplayLinkStop` and the next resize freezes the app ([discussion #14427](https://github.com/ghostty-org/ghostty/discussions/14427), upvoted). Stable 1.4.0 carries it, so the move to the stable cask below brings it. If it recurs on the new build, that is worth a comment on #14427.
- [ ] Move back to the stable `ghostty` cask: 1.4.0 carries the macOS 27 titlebar-tabs fix ([#13069](https://github.com/ghostty-org/ghostty/pull/13069), merged 2026-06-22, absent from 1.3.1). With `macos-titlebar-style = tabs` the stable 1.3.1 collapsed the tab bar into a stub box beside the `+` on macOS 26/27, so this machine runs `ghostty@tip` for the fix and tracks main as the price. `ghostty-update --to ghostty` makes the move at a stopping point, from any tab: `brew uninstall --cask ghostty@tip` then `brew install --cask ghostty`, quitting Ghostty and resuming the sessions in their restored tabs (`--dry-run` first; docs/desk.md, "Tabs"). The config needs no edit, since `tabs` is what both builds are configured for. Several other Tahoe-era titlebar-tab bugs are open upstream, so check the tab bar on 1.4.0 rather than assuming one fix settles it.
- [ ] Investigate user-authored skills in Claude Desktop. Live experiment (2026-05-08) confirmed local-bundle edits at `~/Library/Application Support/Claude/local-agent-mode-sessions/skills-plugin/<workspace>/<plugin>/` are wiped on app launch — Desktop syncs from a remote marketplace (`creatorType: "anthropic"` only; flags `remote_marketplace_migration_done_v1`, `dxt:allowlistCache`). Revisit if Anthropic ships a documented user-skill mechanism (DXT sideload, marketplace upload, `skill-creator`-driven registration that actually persists, etc.). Goal: get our `confluence` skill (and others) usable in Desktop instead of only Code.
- [ ] Add a permission/auto-mode segment to `claude/statusline.sh` once `permission_mode` lands in the statusLine JSON; check for the field on upgrades. Asked for in anthropics/claude-code#89126 and #93803.
- [ ] Watch anthropics/claude-code#90879, the startup warning on the `git -C * <subcommand>` allow rules: when it is fixed, check the warning is gone. The rules stay as they are (`AGENTS.md`, "Auto-Approved Commands").
- [ ] Watch anthropics/claude-code#66402, `/model` and `/effort` persisting to the global `settings.json`: when a session-only scope lands, use it. Until then the `model` key stays out of the tracked file (`ANTHROPIC_DEFAULT_MODEL` in `.shellrc`), a stray `effortLevel` write shows in `git diff`, and `CLAUDE_CODE_EFFORT_LEVEL` stays unset because it makes `/effort` refuse live changes. Partly landed: since 2.1.257 the `/model` picker's `s` (use this session only) keeps the effort column in the session too (#86873, closed 2026-11-29); `enter` and `/effort` still write the global file, and #66402 is still open.
- [ ] Watch anthropics/claude-code#95929, full diffs in the transcript for files a shell command changed (a `git pull`, a rebase): no setting turns it off, so set one when it lands.
- [ ] Watch anthropics/claude-code#76684, no redo in vim mode: when `chat:redo` lands, bind it and drop the Ctrl+R unbind in `claude/keybindings.json`.
- [ ] Watch anthropics/claude-code#100828 (ours), no `VimNormal` keybinding context: when it lands, turn off `/` opening history search and bind Ctrl+R to redo in normal mode only.
- [ ] Watch anthropics/claude-code#101309 (ours), instructions for unprompted compactions and a prefilled kick-off: `claude/hooks/compact-handoff.sh` stands in on two undocumented behaviours (PreCompact stdout joins the instructions, idle compaction runs at all), so recheck them on upgrades, and shrink or drop the hook when either ask lands. Owed: checking the hook as changed in `8b5a998` in a session on 2.1.328 or later. From that version an automatic compaction rebuilds the system prompt the way `/compact` does, where it reused the session's earlier one, so confirm there that the hook's instructions still reach an automatic compaction.
- [ ] Watch anthropics/claude-code#103483 (ours), `idleCompaction: true` as an opt-in that also runs under the prompt-cache keepalive: set it when it lands.
- [ ] Watch anthropics/claude-code#112425 (ours), skills restored in full after every compaction, deleted and changed ones included, and #91689 (our comment on its Issue B), the last few files read restored in full: the `stale-skills` mod (`claude/mods/stale-skills/`) stands in (it lists restored skills and files as paths instead of restoring their text), on a personal account only, since an organisation's server-managed settings bypass it. It loads straight from the repo on both platforms (`README.md`, "AI agents"), so an edit to it reaches the next session. When both land, drop the mod and the marketplace and plugin entries in `claude/settings.json`. Owed on the Mac: delete the old root-owned copy at `/Library/Application Support/ClaudeCode/mods` by hand (`sudo`), which nothing reads any more.
- [ ] Watch anthropics/claude-code#108586, a claude.ai login's fixed lifetime on always-on hosts (it asks for sliding or remote renewal): when it lands, the login warning (`claude/login-expiry.sh`, the status line's `login` countdown, desk's login check and undelivered-brief notification in `docs/desk.md`, "Login expiry") shrinks or goes.
- [ ] Watch anthropics/claude-code#110403 (ours), a paused subagent re-sending its whole history (five-minute cache, no idle compaction, no compaction on demand): when one of the three asks lands, use it and revisit the paused-worker rule in the `execution` skill, "Continue an existing agent by default".
- [ ] Watch anthropics/claude-code#113956 (ours), idle compaction and a one-hour cache option on usage overage: overage drops sessions to the five-minute cache, so none idle-compacts until the limit resets (`handoff` skill, "A compaction nobody prompted"). When it lands, set the option and drop that sentence.
- [ ] Watch anthropics/claude-code#113174, idle compaction stopping for good once an interactive session is resumed: a likely cause of earlier sessions that sat idle on the one-hour cache without compacting. When it is fixed, recheck `claude/hooks/compact-handoff.sh` on a resumed session.
