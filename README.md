# dotfiles

Personal dev environment: zsh, Neovim, Ghostty, Git, AI agent configs. Cross-platform (macOS + Ubuntu).

## Layout

| Path | What |
|---|---|
| `.zshrc`, `.zprofile`, `.bashrc`, `.profile`, `.shellrc` | Shell init; `.shellrc` is sourced by both bash and zsh |
| `.gitconfig` | Git config |
| `.fzf_config` | fzf defaults (rg-backed file list) |
| `ripgrep/ripgreprc`, `.ignore` | ripgrep: skip VCS ignore files and read hidden ones, so a search crosses into nested repos; `.ignore` holds what stays out regardless |
| `nvim/` | Neovim Lua config (lazy.nvim, native LSP, blink.cmp, telescope, gitsigns, diffview, gruvbox.nvim) |
| `ghostty/config` | Ghostty terminal config (Fira Code, Gruvbox Dark Hard, split nav on Dvorak home row) |
| `hammerspoon/init.lua` | macOS window layout (picker on `Opt+Cmd+T`, three-column + one-off placement) — see `docs/window-layout.md` |
| `hammerspoon/break-timer.lua` | macOS break reminder: an overlay that never takes the focus, its settings at the top of the file. `init.lua` loads it; keys in `docs/keyboard.md`, "The break reminder's keys" |
| `claude/` | Claude Code global config (`settings.json`, `statusline.sh`, `keybindings.json`), symlinked into `~/.claude/` |
| `claude/desk-run`, `claude/desk-lib/`, `nvim/lua/desk/` | Desk: a notes file with suggestions staged beside it and reviewed in nvim, scheduled passes that hand a brief to a central session, and a ticket follower — see `docs/desk.md` |
| `docs/token-use.md` | What the agent set-up does to use fewer tokens: one entry per practice, with the setting or file, why it saves and the trade-off |
| `claude/claude-usage-baseline` | Delegation and token baseline from transcript metadata, split at a date; the measurement step in `docs/agent-setup-retune.md`, on re-tuning the agent setup for a new model |
| `claude/claude-usage-tally` | Where token usage went over a window, priced at API list price as a proxy for subscription drain: strong-tier share, subagent share, cold wakes, a one-hour-cache what-if; see `docs/agent-setup-retune.md`, "Where the usage went" |
| `agents/skills/` | Agent skills — single source, symlinked to `~/.agents/skills/` and `~/.claude/skills/` (global) plus `~/dotfiles/.claude/skills/` for repo-only skills |
| `secrets/` | Example secrets templates (real secrets live in `~/.secrets.env`, untracked) |
| `macos/` | macOS-only: keyboard remapping (Caps Lock, fn/Ctrl swap) via `hidutil` and a login agent — see `macos/README.md` |
| `system/` | Linux-only: GNOME keybinds, logind, battery conservation, systemd user-manager OOM policy — see `system/README.md`, and `docs/machines/` for one machine's quirks and open items |
| `git-hooks/` | Repo-local git hooks (`core.hooksPath`): `commit-msg` enforces 50/72 title + reflows body at 72, `pre-commit` delegates to the `pre-commit` framework if installed |

## Setup

On a fresh machine:

1. Run `setup.sh` step-by-step (it's a checklist, not a script — different steps for macOS vs Ubuntu).
2. Run `install_symlinks.sh` to place the symlinks.
3. Work machines need additional setup, which is kept out of this repo.
4. Copy `secrets/secrets.env.example` to `~/.secrets.env`, edit, `chmod 600`.
5. Open nvim — lazy.nvim bootstraps itself and installs plugins. `:Mason` to install LSP servers.

## Platform notes

- **macOS:** Homebrew for packages, including all zsh plugins (`$HOMEBREW_PREFIX` is `/opt/homebrew` on Apple Silicon, `/usr/local` on Intel — shell config resolves either). Ghostty config at `~/Library/Application Support/com.mitchellh.ghostty/config`.
- **Linux (Ubuntu):** `apt` for base packages and most zsh plugins; pure isn't packaged, so it's cloned to `~/.local/share/zsh/plugins/pure`. Ghostty config at `~/.config/ghostty/config`. See `system/` for GNOME settings, power management, keyboard fixes.

Conditional logic in `.zshrc` and `install_symlinks.sh` handles the divergence. Detection uses `uname` / `IS_MAC` in shell, `vim.fn.has('macunix')` in Lua.

## Prerequisites

Ghostty 1.3+, Neovim 0.11+, zsh, mise (for node/python), ripgrep, fzf, eza. `fonts-firacode` / `font-fira-code` for ligatures.

## Ghostty usage

One Ghostty window per role, tabs for project switching. Splits are available (`Ctrl+h/t/n/s` for nav — Dvorak home row) but not core to the workflow. Cross-window focus and the broader layout design: see `docs/window-layout.md`.

## Neovim

Lua config under `nvim/lua/`: `options.lua`, `keymaps.lua`, `autocmds.lua`, `plugins/*.lua`. Leader is `<space>`. Native LSP configured via `vim.lsp.config()` / `vim.lsp.enable()` (Neovim 0.11 API). Language servers installed via mason.nvim. Formatting via conform.nvim, linting via nvim-lint, completion via blink.cmp. File picker: telescope.nvim with fzf-native. Git: gitsigns + diffview. File browser: oil.nvim (open with `-`). LaTeX: vimtex. Inline AI completions: copilot.vim. Keymap discovery: which-key.

**A file changed on disk.** Focusing nvim or entering a buffer checks for it (`autocmds.lua`). An unmodified buffer reloads and says so. One with unsaved edits opens the disk version in a read-only diff split above it instead of nvim's keep-or-load prompt (`nvim/lua/diskmerge.lua`), the cursor staying in your buffer: `n`/`N` move between differences (the search's own while one is highlighted), `do` takes a hunk from disk into your buffer, `dp` in the split does the same, `:w` saves the merged buffer without the changed-since-reading prompt, and `q` closes the split, leaving your buffer as merged. The bar above the split names the keys. A buffer not on screen gets its merge when it is shown, a desk review open on it ends first ([docs/desk.md](docs/desk.md#the-review)), and a deleted file or one whose content did not change (only its timestamp) gets nvim's own handling.

## AI agents

- **Claude Code** is the primary agent. Global instructions in `agents/AGENTS.md` (vendor-neutral), settings in `claude/settings.json`; both are symlinked to `~/.claude/`. Two accounts are isolated via `CLAUDE_CONFIG_DIR`: `~/.claude/` (personal, default) and `~/.claude-work/` (work). Shell functions `claude-personal` / `claude-work` in `.shellrc` set the config dir before launching; bare `claude` resolves the account from a `CLAUDE_CONFIG_DIR` that names one of the two dirs (so a session started inside a session keeps its account), then `$CLAUDE_DEFAULT_ACCOUNT`, then the shared `$DEFAULT_ACCOUNT`, defaulting to `personal`. Set the account in `~/.shellrc.early` (untracked, supplied by the overlay): `export DEFAULT_ACCOUNT=work` flips every account-aware tool at once, or use `CLAUDE_DEFAULT_ACCOUNT` to override just this one. Shared config (CLAUDE.md, settings) is symlinked from `~/.claude/` into `~/.claude-work/` via `install_symlinks.sh` — credentials in each dir's `.credentials.json` are not shared. Skills are deliberately *not* shared that way: each account gets its own directory, linked straight from this repo, so an overlay repo's skills reach one account only (`docs/overlays.md`). `claude-*` also exports `GH_CONFIG_DIR` so the bundled `gh` CLI targets the matching account.
- **Desk** instances follow the account too: `DESK_PERSONAL_CONFIG` / `DESK_WORK_CONFIG`, with `DESK_PERSONAL_STATE_DIR` / `DESK_WORK_STATE_DIR`, machine-local in `~/.shellrc.early`, name each account's instance. `claude-*` give their session the account's as `DESK_CONFIG` and `DESK_STATE_DIR`; a plain shell, and so nvim, gets `$DESK_DEFAULT_ACCOUNT`'s, then `$DEFAULT_ACCOUNT`'s; a `DESK_CONFIG` exported by hand wins. See "Instances and accounts" in `docs/desk.md`.
- **Work seats.** Work subscriptions run side by side as config dirs of the one work account: `~/.claude-work/` (seat 1, `claude-work`), `~/.claude-work-2/` (seat 2, `claude-work-2`) and `~/.claude-work-3/` (seat 3, `claude-work-3`), set up alike by `install_symlinks.sh`. Pick a seat by the function you launch with; log in once per seat (`/login` inside it) and never switch login inside a session, which drops that session's claude.ai connectors. Bare `claude` inside a session keeps the seat it was started on, and the status line starts with `w1`, `w2` or `w3`. Per seat, so done once on each: the login (a Keychain entry keyed by the config dir's exact path, which is why a seat is always launched through its function), claude.ai connector sign-ins (per subscription), `claude mcp add` registrations, transcripts and session pid files (`projects/`, `sessions/`), history, and the usage limit. Shared: settings, `CLAUDE.md`, keybindings and `~/.claude/plugins` (symlinks), the `gh` login and desk instance (they follow the account), the session event log, message queues and desk state (all keyed by session id). The session tools read through `session-status.sh`, which run from either work seat lists the sessions of both, each with its `config_dir`, so `desk-queue`, `desk-follow`, `close-session.sh`, `restart-session.sh` and `reopen-sessions.sh` work across seats unchanged; `claude-usage-tally` reads every `~/.claude*/projects` (pass `--root` for one seat). A further seat is another `~/.claude-work-<n>` plus a function in `.shellrc` and an entry in the installer's seat list; the scripts find it by that name. Scheduled desk passes run on whichever dir their scheduler job's `CLAUDE_CONFIG_DIR` names. A session can change seat: `move-session-seat.sh [--end] <id|name> <seat>` moves its transcript, subagent directory and file history to the named seat and resumes it there, in its desk terminal when the desk hosts it (else it prints the resume command, and a second run finishes the move); `--end` first ends a live one that is idle in the desk. A seat logged in to another organization makes Claude Code copy the session into a new id holding only what came since its last compaction, so the move then gives the new id the old name, moves the follow list and the session queue to it, and records an alias that `session-status.sh resolve <old id>`, `desk-follow` and `desk-queue` follow; the old id's transcript stays on the new seat as the full history. The script's header has the steps. A session a fresh one takes over gets the same kind of alias: `session-status.sh` records it when a live session takes the user-set name of an older one that is not running (or by hand, `session-status.sh renew <old> <new>`) and moves the follow list and queue with it, and a chain of aliases is dropped once none of its sessions' transcripts is left. `CLAUDE_WORK_SEAT` in the untracked machine file picks the seat bare `claude` starts on.
- **gh CLI** uses the same pattern: `gh-personal` / `gh-work` shell functions point at `~/.config/gh-personal` / `~/.config/gh-work`; bare `gh` inside a repo uses the account mapped to its origin's SSH host alias by `$GH_ACCOUNT_BY_HOST` (machine-local, `~/.shellrc.early`), so it pushes as the same account git does; otherwise it honors an explicit `$GH_CONFIG_DIR` (so `claude-*` sessions inherit their account), then `$GH_DEFAULT_ACCOUNT`, then the shared `$DEFAULT_ACCOUNT`, defaulting to `personal`. Per-process env vars mean concurrent sessions don't stomp each other. The wrapper auto-injects `--insecure-storage` on `auth login` / `auth refresh` so tokens land in each dir's `hosts.yml` (chmod 600) instead of the system keyring — the keyring is keyed by host only, so two accounts would otherwise collide on one entry and the last write would silently win for both (`gh auth status` reads the user label from `hosts.yml`, not the actual token, so the breakage isn't obvious). Use `command gh ...` to bypass the wrapper.
- **Skills** live in `agents/skills/`; the `generic_skills` array in `install_symlinks.sh` is the list of those every account gets, and that script links them into the agent-neutral `~/.agents/skills/` and into each Claude account's own skills directory. Skills that are not generic — repo-local ones for working in this repo — are linked into its own `.claude/skills/` instead, and are gitignored there. (Skills specific to a project, system or employer are kept out of this repo and linked in separately — the pattern for that, and for composing this repo with a more specific setup generally, is in `docs/overlays.md`.)
- **Mods** (Claude Code plugins with a hooks module) live in `claude/mods/`, a local marketplace named `dotfiles-mods`. `claude/settings.json` declares it at `~/dotfiles/claude/mods`, the repo itself, on both platforms and for both accounts, and enables its plugins, which load in place from there at session start, with no `claude plugin install` and no link. So an edit to `claude/mods` takes effect at the next session start or `/reload-plugins`. A Mac set up before this may still hold an old root-owned copy at `/Library/Application Support/ClaudeCode/mods`; nothing reads it any more, and it can be deleted by hand (it needs `sudo`). `claude plugin validate claude/mods` checks the marketplace and every mod in it.

## Work-specific setup

Anything tied to an employer, a client, or an internal project — tooling, secrets, skills, agent config, git identity — is kept out of this repo, and work machines set it up separately.

What this repo provides is two untracked hooks for it to attach to, both no-ops when the file is absent: `.shellrc` sources `~/.shellrc.early` (ahead of the mise block, so it can set env mise depends on), and `.gitconfig` includes `~/.gitconfig.local` (after `[user]`, so it can override the identity or add conditional includes). `docs/overlays.md` writes up why the reference runs in that direction, the full set of slots a more specific setup can attach to, and the rest of the tiering pattern.

## Outstanding work

See `TODO.md` for concrete remaining items and `docs/ideas.md` for unexplored directions.
