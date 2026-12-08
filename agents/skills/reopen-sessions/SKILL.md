---
name: reopen-sessions
description: 'Reopen the Claude Code sessions that were open before a restart, each resumed in a background Ghostty tab, with `reopen-sessions.sh`. USE FOR: "reopen my sessions", "what was open before the restart", "bring my tabs back", restoring sessions after a reboot, a crash or quitting the terminal, opening chosen idle sessions from that list. DO NOT USE FOR: resuming one named session the user is already pointing at (just `claude --resume <id>`), listing every session ever (`session-status.sh`), closing sessions.'
allowed-tools: Bash, Read
---

# Reopen sessions

`reopen-sessions.sh` (linked onto `PATH` by `install_symlinks.sh`) finds the sessions that were still open when the machine last went down, or that stopped since without the user ending them, and resumes the active ones, each in the tab Ghostty restored for it when there is one idle at a shell prompt, else in a new background tab (on Linux, each in a new Ghostty window). Its header documents the rules; what follows is how to run it for the user.

Always call it by that bare name, as in the commands below, never by a path: the permission rule that lets it run without a prompt matches the command as typed.

## Steps

1. **Always run `reopen-sessions.sh --dry-run` first.** It opens nothing and writes nothing.
2. **Show the user the list**, grouped: what would be reopened (saying which go back into their restored tab and which into a new one, from `placement` or the detail), what is already running, what the desk surface hosts, what is idle (with each one's last-message date), and any failures with their reason. Use names, not ids, with the date in plain words ("last message Friday"); keep ids for the follow-up command.
3. **Then act on what they asked.**
   - Asked to reopen: run `reopen-sessions.sh` straight after showing the list, without asking again, unless the dry run holds a surprise worth a word first: more than a handful to open, or failures.
   - Asked only what was open: stop after the list.
   - To open chosen idle ones too: `reopen-sessions.sh --session <id>` (repeatable; a full id or an 8+ character prefix). That opens them even though idle.
4. **Report the real run's outcome** the same way, from its output, not from the dry run.

## Reading the output

One tab-separated line per session, then a summary line:

```
<status>  <id>  <last message YYYY-MM-DD HH:MM>  <idle working days>  <name>  <cwd>  <detail>
summary   dry_run=… opened=… restored_tab=… rang=… would_open=… running=… idle=… failed=… desk=… older_orphans=… ended_deliberately=… idle_after_working_days=N(source) went_down_after=… booted=…
```

`--json` gives the same as `{summary, sessions: [...]}`; prefer it when you need to pick fields out.

| status | means |
|---|---|
| `would-open` | dry run: this one would be resumed |
| `opened` | resumed in its restored tab or a background tab (`placement` in JSON: `restored-tab` or `new-tab`; the detail says why a new tab was used); `confirmed_live` (JSON) or the detail says whether it has come up yet, and `bell_rung` or the detail whether its tab got the bell |
| `running` | was open at the shutdown and is already live again; left alone |
| `desk` | hosted in the desk surface: running there, or stopped there and left to the desk's own restore (`node ~/dotfiles/desk-surface/cli.mjs restore`); never opened in a tab. Asked for by id (`--session`), a stopped one opens in a tab like any other |
| `idle` | its last human message is at least the threshold in working days old; listed, not opened |
| `failed` | not opened; the detail says why (a malformed id, a missing cwd or transcript, a timeout, a locked screen, the tab helper declining) |

Whether a session was left open is the session reader's call (`left_open` in `session-status.sh`); the detail only says which kind it was: "no end recorded", or "ended without the user". `ended_deliberately` counts the sessions the user ended themselves, which are never reopened, not even with `--session`.

Exit codes: `0` nothing failed (including nothing to do), `1` at least one session failed, `2` usage error, `3` the store or reader could not be read, so there is no list at all. On `3`, say so rather than reporting "nothing was open".

## Things to know

- To end a session so it isn't reopened next time, tell the user: Ctrl+C twice or `/exit`. Closing the tab doesn't count; it reads the same as a shutdown.
- A restored tab is found by the Ghostty terminal id the session recorder noted when the session started, resumed, or had its tab focused, never by cwd. A tab that is gone, busy, or claimed by a newer session gets a new tab instead; a resume typed into a tab by a call that timed out is reported `failed` and not repeated elsewhere, so look at that tab first.
- The 🔔 a tab had before the restart is not restored as such. Instead, once a reopened session is live, the command rings its tab when its last turn was waiting on the user (the bell hook's own check: a `[needs-you]` line or a closing question). Name the rung ones when reporting; they are the ones to look at first.
- On macOS a locked screen makes every open fail with that reason; ask the user to unlock and run the command again.
- `older_orphans` counts sessions left open by an earlier boot (weeks-old crashes). They are not listed; `--all-boots` lists them if the user asks.
- The idle threshold is the desk config's `close_after_working_days` (from `DESK_CONFIG`, else `~/.config/desk/config.json`), otherwise 3; `--idle-days N` overrides it for one run.
- Never call the tab helper (`desk-open-tab.sh`) yourself to "finish the job": the command is what refuses empty ids, re-checks that a session is not already live, and keeps each open from hanging.
- A `failed` with a timeout may still have opened its tab late. Run `--dry-run` again before retrying; a session that came up shows as `running`.
- A session whose transcript belongs to another Claude config directory fails with that reason; it can be reopened by running the command with that `CLAUDE_CONFIG_DIR`.
