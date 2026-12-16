# Desk surface

One window over terminals hosted in ptys: the one in focus on the stage, the rest as numbered cards. What runs in a terminal is a Claude Code session ("session" means one of those), an editor on a file, or a plain shell.

- `holder.mjs` keeps the ptys; `server.mjs` reads screens and hooks, types answers and keeps `restore.json`; `app/` is the Electron window.
- Everything that knows Claude Code's screen, hooks, transcripts and flags is in `lib/claude.mjs`; how a session or shell is started is `lib/launch.mjs`.

## Run

```
npm install && npm test
node measure/desk-scratch.mjs start --dir /tmp/desk   # scratch sessions and a notes file
node_modules/.bin/electron app/main.mjs --dir /tmp/desk
node measure/desk-scratch.mjs stop --dir /tmp/desk
```

A screenshot run (`--shot`, `app/main.mjs` has its flags) and the `measure/` scripts are tests: they need `--dir` and refuse the state dir of real use (`lib/client.mjs`, `testDir`), since a window on it resizes the terminals being worked in.

For real use, leave out `--dir`: the state dir is then `~/.local/state/desk-surface` (`$DESK_SURFACE_DIR`, else under `$XDG_STATE_HOME`, when set), which survives a restart. Real use runs from the main dotfiles checkout, never a worktree, after `npm ci` there. On macOS, `launcher/make-app.sh` builds "Desk Surface.app" into `~/Applications`, so Cmd + Space and its name opens the window, or brings the open one forward; `node cli.mjs window --focus` does the same from a shell.

```
node cli.mjs window --focus
node cli.mjs open --cwd <dir> --seat <config dir> [--name <n>] [--prompt <p>] [--resume <session id>]  # a Claude Code session in a new terminal
node cli.mjs shell --cwd <dir>                                              # a new terminal, starting nothing
node cli.mjs kill --id <desk id>                                            # close a terminal (Cmd+W, Cmd+W)
node cli.mjs list                                                           # what runs, by desk id
node cli.mjs log [--n 40]                                                   # the last events
```

The notes file is `$DESK_SURFACE_NOTES`, else `file` in `<dir>/notes.json`: the desk opens an editor on it in a terminal on a state dir's first start, and from then on it is a terminal like any other. The shell terminals start in is `shell` in `<dir>/launch.json`, else `$SHELL`; `env` there goes to every hosted process, on top of a fresh login shell's environment, and `args` to every `claude` the desk starts.

**Stopping.** Closing the window (Cmd+Q) stops only the window: every session keeps running under the holder, and the window picks them up when started again. `node cli.mjs stop` ends every session, the holder and the server; `restore` brings them back.

**Moving a session in.** End it where it runs (`/exit`; `/status` shows its session id), then in a terminal `claude --resume <session id>` (with `CLAUDE_CONFIG_DIR` at its config dir when that is not the default account's), or `node cli.mjs open --cwd <its dir> --seat <its config dir> --resume <session id>`, which refuses while any process is still on that session.

**Taking one back out.** End it in the desk (`/exit` on the stage, which leaves the terminal a shell, or close the terminal), then in a Ghostty tab, in its `cwd` with `CLAUDE_CONFIG_DIR` at its `seat`: `claude --resume <sessionId>`, all three from `<dir>/restore.json` while the slot still runs it. A session ended or closed this way stays so on a restore.

**Taking in new code.** The window compares the checkout with what runs every five seconds, and when they differ one line ahead of the key strip says what changed, what taking it in costs, and the key:

- *window* (page, main code, xterm.js): reloads, no session restarts;
- *server*: restarts in place, every session keeps running;
- *dependencies* (the lockfile moved): `npm ci` first, then both of the above;
- *holder* (and node-pty): every session restarts through restore, history and drafts kept, a turn in progress or a pending prompt lost; the line counts the sessions busy now;
- *Claude Code* (a newer version installed): the sessions still on the old one, each restarting on its own when idle (below).

Cmd + u, u applies the window, server and dependencies, as `node cli.mjs update` does from a shell (`--dry-run` says what it would do). The holder never comes with them: Cmd + u, h shows what it costs and h again confirms; with a session mid-turn or asking that is refused, naming them, and a third h restarts it anyway (`update --holder` from a shell). Afterwards the line says what was done for half a minute, or until a key or a click; one that says the update failed, or that a part still waits for the key, stays until clicked away (`lib/update.mjs`, `doneHides`). The restore's line (below) is its own and stays until clicked: it says what was lost.

The server and the window's page also apply on their own, once the window has been left alone: not focused (or not open), and no key, click, scroll or drop in it for five minutes, with the change committed in the checkout and a minute old. That loses nothing: every terminal runs on under the holder, a session with its unsent text, an editor with its unsaved edit, and the places, stage, card typed into and window where they were (`measure/auto-update.mjs`). A change to the window's main code waits for the key, its page with it, since a window that starts again comes in front of whatever is in front; so does a dependency change, and the holder always does. The line then says "Updated on its own" and what was done, and what waits. Each automatic update is logged (`auto-update`), and each one put off with why (`auto-update-deferred`: focused, used, uncommitted, settling, window, deps, off), when the reason changes. In `<dir>/settings.json`, `{"autoUpdate": false}` turns it off and `autoUpdateQuietMinutes` sets the five minutes.

**Restarting a session** onto a new Claude Code: Cmd + r, r on the staged one, or `node cli.mjs restart --id <desk id>`. Only claude ends: the terminal's shell, the one `claude` was typed in or the desk started it from, resumes it there, so the shell's background jobs, exported variables and history stay, and the session keeps its place, seat, the flags it was started with and its unsent text. It is refused while the session works or asks, when it was started with a flag a resume cannot carry (the ones `restart-session.sh` refuses), or when no shell is known to resume it (claude not started through the `claude` function, or before restarts kept the shell). From the last look until the session is back, typing to its terminal is dropped, and how much is logged. A card names what a restart would bring in (`restart: <reason>`, from `claude/session-stale.sh`: a new version or another account). A session with a reason that has sat at its prompt for an hour, off the stage, untyped in, with nothing asked or running in the background, is restarted on its own, one at a time, logged with its reason, after a last look that it is still off the stage and untouched; its card says so until its next turn, and so does a restart that failed, with why. In `<dir>/settings.json`, `{"autoRestart": false}` turns that off and `autoRestartIdleMinutes` sets the hour.

## Keys

The window's own keys; every other press goes to the terminal on the stage, or to the one whose card was clicked (Ctrl + c always does, Esc too unless a two-step key waits, and Cmd + c and Cmd + v copy and paste). A place key is the key whose Shift gives the place's digit on Programmer Dvorak (`lib/keys.mjs`): 1 to 9, then 0 (`*`), the tenth, as on the number row; the key strip names them as N. Places past the tenth have no key and are numbered 11 and up.

| Keys | What they do |
| --- | --- |
| Ctrl + N | that place's terminal on the stage |
| Click a card | type into its terminal there, the stage keeping what it shows; a click anywhere on the card typed into keeps the typing there, as on the stage; click the stage to type on the stage again, as Ctrl + N also does |
| Ctrl + Tab, Ctrl + Shift + Tab | type into the next, previous terminal as the window shows them, where it is, as a click on its card does: the staged one first, then the cards top to bottom, as grouped (below); nothing moves (the owner's Left Ctrl and Left Shift taps, through Hammerspoon) |
| Ctrl + Return | the card typed into goes on the stage, and the typing with it; pressed on the stage, the terminal staged before comes back, so a second press undoes the first. It never reaches the terminal: xterm.js sent it as a plain Return, and Claude Code's send-now is still Ctrl + x, Ctrl + s |
| Ctrl + Shift + Return | pin the card typed into as the secondary card, or unpin it; pressed on the stage, the terminal staged before (as Ctrl + Return would bring back). The pin (◇, at a card head's right end while the pointer is over the card, ◆ on the secondary) does the same for its card |
| Opt + N | open or close that card's last lines, or give a running session's, a shell's or an editor's card more room |
| Shift + Return | a newline in Claude Code's prompt, as in Ghostty; Return elsewhere |
| Wheel, trackpad over a card | a card drawn as its terminal's screen (a shell's, an editor's, a Claude Code session's typed into, pinned or running) scrolls as the stage does: wheel reports to a program that asked for the mouse (Claude Code's own scroll), arrow keys to one on the alternate screen that did not, else the scrollback, which the card shows until it is at the bottom again. A session's summary card, at rest, has no screen to scroll and takes no wheel: click it, or stage it. The typing and the stage stay where they were |
| Cmd + click a link | open it in the default browser (http, https, mailto), as in Ghostty; in Claude Code's fullscreen mode, and in a Claude Code card typed into, a plain click opens it too, as Claude Code does in Ghostty |
| Drag, double click, triple click over a card | select text in it, as in a terminal: from the press to the pointer, a word, a row; copied as it is selected when Ghostty's copy-on-select is on, and by Cmd + c. The typing stays where it was, so Cmd + v and what is typed next go to the terminal typed into, a card's or the stage's |
| Drop files | their paths typed into the terminal dropped on, as Ghostty types them: on the stage, the staged one; on a card, its terminal, the card saying so when not typed into |
| Ctrl + & | show or hide the key strip |
| Cmd + f | find in the terminal typed into, the staged one or a card's: Enter the next match up the screen and scrollback, Shift + Enter the one before, Esc closes and typing goes back; for a card, the bar shows the match's line |
| Cmd + m, then N | move the staged terminal to place N, trading with whoever holds it |
| Cmd + r, then r | restart the staged session in place; the first press says why it is worth it |
| Cmd + u, then u | take in new desk code: window, server, dependencies; the first press says what it restarts |
| Cmd + u, then h, then h | restart the holder too, and so every session; mid-turn, a third h is asked |
| Cmd + t | a new terminal in the staged terminal's folder, starting nothing |
| Cmd + w, then Cmd + w | close the staged terminal, ending what runs there; the first press names it |

A two-step key waits without a timeout; Esc cancels it, and any other key cancels it and then does what it always does.

## Terminals

What sits in a place is a terminal: the login shell, interactive, as a Ghostty tab is. What runs in it is its kind, and its card follows: a Claude Code session at rest shows its summary (last message, what it is doing now, and text left unsent in its prompt box: "✎ draft" in the card's head and the draft's start on one quiet line, never logged), and a running one its screen; an editor and a shell show their screen, drawn for the card.

- **A session.** `claude` typed in a terminal, through the owner's wrapper, which picks the account as in any terminal, becomes its session: the desk sets `$DESK_SURFACE_PLUGIN` for each terminal's shell, the wrapper then adds the desk's hooks plugin, and the session's first hook tells the server which session runs in which terminal. From then on its card, `where`, `show`, restart and automatic restart treat it as one the desk started. One the desk starts (`open`, a restore) runs the same way, in a shell that stays. Exiting Claude Code in any way (`/exit`, Ctrl+C twice) leaves the shell prompt, and the terminal stays; Ctrl+C always goes to the terminal.
- **An editor.** vim or nvim on a file, typed at a terminal's prompt (`nvim notes.md`), is found under its shell every few seconds (`lib/editor.mjs`) and makes the terminal an editor's until it quits, which leaves the shell. One another program started (git's commit message, Claude Code's external editor) is that program's. The notes are nothing more: the file the desk opens an editor on in a terminal on a state dir's first start (`notes.json`), in any place, moved like any other.
- **A shell**, with nothing running, or running something the desk does not read.

**How warm a session is.** A dot in each session's card head, and in the stage's head with words, says one of three (`lib/heat.mjs`):

- *running* (filled green): a turn in progress, asking you mid-turn included, or work of its own in the background: a shell it started (a background Bash, a Monitor), a subagent, a wakeup or session cron in its process. These are the checks a restart goes by (`claude/desk-lib/restartable.sh`), and the card says which ("done since 14:02 · a subagent").
- *warm* (amber): nothing running, and a turn now would find its prompt cache warm: its last model call is within the cache's lifetime, an hour for these sessions, less a minute. The rule is the follow pass's (`claude/desk-lib/cache-clock.sh`), so a session the follow pass would queue for is never shown warm. The stage's head says until when.
- *cold* (a ring): past that, or no model call to tell by; a session gone with the holder is warm or cold by the same clock.

The server reads what is in the background and the cache's clock in one bash (`lib/heat.sh`) for the sessions at rest, again when a transcript changes, while something runs in the background, and once a minute; each change of warmth is logged (`heat`). What it cannot see: a background shell started by something other than Claude Code's Bash, and a schedule made other than through its tools.

The cards are grouped by it, top to bottom, under place 1's card and the secondary card if one is pinned (Decisions): running, warm, cold, then shells and editors; within a group by place, 0 after 9. Places and their keys never change, so a move (Cmd + m) changes the order within a group only. A card moves to a new group once that has held for ten seconds, and not while a card is typed into, a move waits for its place, or the pointer is moving over the column; a group starts with a little more room above it.

The column's height goes to the cards that use it. A session at rest (warm or cold, not typed into or opened) has a compact card: its head and last message, and what it is doing only when that is more than "nothing running", with nothing below. A running session's card shows its screen, filling the card, as a shell's or an editor's does; those share what is left, and one typed into or opened (Opt + N) gets more of it (`lib/heat.mjs`, `room`). A session's card that shows its screen (running, typed into, or the secondary card) keeps its head (place, warmth, name, state, the draft mark) and drops the "last:" and "now:" lines, which the screen says.

A restore brings back what ran in each terminal: a session that was running, and not ended in its terminal, resumed in a fresh shell; an editor on its file, in a fresh shell, behind its swap-file question after a crash; a shell as a shell in its last directory. A new terminal (Cmd + t) takes the next free place; closing one (Cmd + w twice) counts as closed on purpose. Only a place with a terminal in it has a card: an empty one keeps its number and key, which only says it is empty, and gets a card again when a terminal is opened or moved there. A terminal whose shell has ended takes no typing, and the stage's head says so.

## Tiles

Under the stage, a dashboard's health with its newest alerts and its usage per hour, each with an "open dashboard ↗" link that opens on a plain click, and one line with the Claude seats' usage. The dashboard comes from `dashboardSource` in `<dir>/settings.json`: a file (absolute, or relative to the state dir) or an http(s) URL, read every `dashboardEverySeconds` (60). With none set the area says so in one quiet line; one that cannot be read says why.

The source is JSON, every field optional but `version`:

```json
{
  "version": 1,
  "at": "2026-12-15T09:00:00Z",
  "health": {
    "title": "what it is the health of",
    "status": "ok | degraded | down",
    "summary": "one line",
    "url": "https://…",
    "alerts": {
      "open": 2,
      "openLabel": "open",
      "oldestOpenAt": "2026-12-08T10:00:00Z",
      "advisories": 1,
      "newest": [
        { "at": "2026-12-15T08:35:00Z", "title": "…", "claimedBy": "a name or null",
          "status": "open | unmarked | looking | in progress | done | live", "endUsersAffected": true,
          "impact": "what a bot judged it does", "url": "https://…" }
      ]
    }
  },
  "usage": {
    "title": "what is counted",
    "url": "https://…",
    "hours": [ { "hour": "2026-12-15T08:00:00Z", "count": 1234 } ]
  }
}
```

The header says `open`, the alerts not done, by `openLabel` ("open" when not given), with the age of the oldest of them from `oldestOpenAt` ("2 open · oldest 3 h"), and `advisories`, notices to read that are not alerts, beside it when there are any ("1 advisory to read"). Alerts are newest first and the first three show, each with when, its status, who claimed it and whether end users are affected, and under it a bot's read of its impact where there is one. Hours are counted up to the last full hour: the one still running is left out, and the last 24 show. Only http and https links are kept (`lib/tiles.mjs`).

The health can come from Slack instead: with `alerts` in `settings.json` (`{"channels": ["<channel id>", …]}`, the other keys in `claude/desk-alerts`), the server runs `claude/desk-alerts` every `alerts.everyMinutes` (10) while a window is open, and its health stands in for the dashboard's, whose usage still shows. An alert is a top-level post that says a monitor rule "fired (…)" or starts with `:rotating_light:`, its title without a trailing subscription id in parentheses; escalations, Slackbot's copies of mails, Service Health notices and reports are left out. One whose rule is an advisory (its name says "advisory", or the post says "Severity: sev4") is counted as one to read and never listed, so what is listed is sev0–3 and the alerts that give no severity, such as the application error alerts. Its status is the furthest reaction on it (`:eyes:` looking, `:hammer_and_wrench:` in progress, a check done, none unmarked) and who claimed it is who added that reaction; the bot's read is the headline of an "Ops bot" finding in its thread. The header counts those without a check as "unmarked", not open: an alert post nobody marked says that nobody recorded a close, not that something is still wrong, and a "resolved" post after it (the metric dropped) closes nothing; the lookback is what takes one off. For the same reason the health badge stays empty: reactions say who has an alert, not how the service is. What would set "degraded" or "down" is a real signal, none of them read yet: an open Hubble incident, an unresolved Service Health incident, a status page. The reads are one restricted call to the account's own Slack connector, on haiku unless `alerts.model` says otherwise, pinned by the deny hook to the reads built for it (`claude/desk-lib/slack-read.sh`), plus a second for the reactions and threads that moved since the last run. It writes `alerts.json` in the contract above, open alerts ahead of done ones so one still open is never hidden behind three done, and the log gets its counts and cost (`alerts`), never a message's text.

The seats' line is read from the files the statusline writes (`usage-<seat>.json` under `$XDG_STATE_HOME/claude`), as the statusline shows it: per seat (w1, w2, …) the five-hour and the week's window as time left and share used, with `!` where `claude/usage-pace.sh` says it runs ahead of pace. A seat's file over six hours old says how old. After them, each model's own weekly window (the strongest model's, on a Max plan) from the reading the statusline shows (`model-usage-<seat>.json`, `claude/model-usage.sh`), by the model's initial: `f:29%`, its pace marked the same way in the seat's basis, its age added past an hour (`f:29%·2h`), and left out past six hours or once its reset has passed, as the statusline does. The line gives the share used where the statusline gives what is left, for every window alike: `f:29%` here is `f:71%` there.

## For agents

All by `node ~/dotfiles/desk-surface/cli.mjs`, against the running desk:

- **Start a session in the desk:** `open --cwd <dir> --seat <config dir> --name <name> --prompt <first message>`, as `claude -n <name> <prompt>` on that seat; `list` gives its desk id. A restore resumes it without sending the prompt again. Or `shell --cwd <dir>` for a terminal, where `claude` typed at its prompt is the desk's like any other.
- **Close a terminal:** `kill --id <desk id>`, which ends what runs there; it comes back on a restore only when asked for by id.
- **Move one in:** `/exit` it where it runs, then `open --cwd <its dir> --seat <its config dir> --resume <session id>`. Out: "Taking one back out" above.
- **Is it here:** `where --session <session id>`; `show --session <session id>` stages it and brings the window forward (what an editor's jump to a session runs, `nvim/lua/desk/hotkey.lua`).
- **Restart one in place:** `restart --session <session id>`. `claude/restart-session.sh` and `claude/session-stale.sh` take this path on their own for a session the desk hosts.

## After a crash or a restart

What comes back, and how; the `measure/` script named shows each part on scratch sessions.

- **Placement is the app's**: places, stage, window bounds and screen are saved on every change and restored exactly; the window opens on its saved screen, fitted to it, or on the primary screen when that one is gone (`full-restore.mjs`, `test/placement.test.mjs`).
- **Each exit is recorded as it happens.** `/exit` (code 0) and closing from the desk stay closed; SIGTERM at a logout (143, also through the shell) and a lost holder come back. In a terminal, `/exit` and Ctrl+C twice leave a shell, which comes back as one (`full-restore.mjs`, `slots.mjs`).
- **What comes back**: a session that was running, resumed in a fresh shell in its place with its unsent text; a plain shell in the directory it was last in; an editor on its file, behind a swap-file prompt whose question the restore's line carries; an edit the editor had not yet written to its swap file is lost (`full-restore.mjs --shell`, `notes.mjs`).
- **A server restart needs nothing idle**: the sessions keep running under the holder and the server picks them up (`restore.mjs`). **A lost holder is said plainly**: the window says how many stopped, what each lost (a turn in progress, a pending prompt or question, from what its hooks last reported), whose unsent text goes back, and the command.
- **One line after any restore**, shown until clicked away and printed by `cli.mjs restore`: what came back where, the text put back, what was refused and why, what was lost.
- **Never two processes on one transcript**: `open --resume` and `restore` refuse a session a live process holds (`guard.mjs`).

The state dir, `~/.local/state/desk-surface` by default, outlives a machine restart. A visible window across a real machine restart has not been seen yet.

`node cli.mjs restore --dir <dir>` starts the server and brings back every session and plain shell in `<dir>/restore.json`, with its unsent text, and prints the account the window then shows. By hand, or with Claude reading that file: first check nothing still runs on it (a `<seat>/sessions/<pid>.json` holding its `sessionId` whose pid is alive: `grep -l <sessionId> <seat>/sessions/*.json`, then `ps -p <pid>`); then in the session's `cwd`, with `CLAUDE_CONFIG_DIR` set to its `seat`, run `claude --resume <sessionId>` (or `--session-id <sessionId>` when it never sent a message), and paste `unsent`. The fields are described in `lib/restore.mjs`.

## Logs

`<dir>/events.log`, one JSON line per event from the server, holder, window and hooks: start-up timings (window, server, holder, each session from spawn to an idle box), each key the window acts on by name, typing it drops and why, each drop by its count and where it went, each link opened by its scheme and host, each card answer with its outcome and refusal reason, failed pty writes, hook and poll errors, session starts and exits with the reason, and each restore's outcome per session. Never what was typed or what a prompt box held. Past 4 MB it moves to `events.log.1`. `node cli.mjs log` prints the tail readably.

## Screen reading

Reading a session's screen leans on the owner's own setup: `CLAUDE_CODE_NO_FLICKER=1` (the alternate screen; the `claude` wrapper sets it) and the status line's leading `[I]`/`[N]` vim mode. Without them a card answer or a restore's text is refused, and the reason names which is missing. Hook-based card states do not depend on either.

## Decisions

- The stage is at most a third of the screen wide, and the cards take the rest; once the cards have as much as the stage, further width is shared evenly (`lib/layout.mjs`). A wider stage only drew longer lines, while the cards, where most of the desk is read, were squeezed. The window is meant for two thirds of the screen, where stage and cards get a third each (on the work monitor, 1124 px each); over a whole screen it is an even split. A narrower window keeps the stage at its third and the cards get what is left, down to 30% of the window, a narrow column under 760 px and none under 520 px. The tile area takes 18% of the height under the stage (140 to 220 px), none under 600 px high; the cards run the full height beside both.

- The terminal in place 1, the central session, always leads the card column, above the secondary card and the groups, whatever its warmth: it is the one returned to most, so it stays where the eye expects it rather than moving between groups. Staged, its entry ("on the stage") leads in its stead.
- One card may be pinned as the secondary card: one kept open with its terminal's screen, as a card typed into shows it, whether typing is in it or not, at the top of the column under place 1's, outside the groups. One at a time: pinning another replaces it, pinning it again unpins it and it goes back to its group, and on the stage it is the stage's entry until staged away. A Claude Code session pinned so has its pty drawn for the card, as one typed into does (`lib/stage.mjs`, `ptySize`). It is saved with the places (`desk.json`), and goes when its terminal does. Ctrl + Shift + Return is the stage key with Shift, which xterm.js sent as a plain Return, as it did Ctrl + Return; on the stage it pins the terminal staged before, since the staged one shows its screen already.
- The notes are a terminal like any other: an editor on the notes file, opened on a state dir's first start, in the first free place, and moved, closed and restored as any terminal is. Quitting the editor leaves its shell, as quitting Claude Code does, rather than starting it again: an editor started again on its own hid a quit typed twice behind a blank card.
- A move is Cmd + m, then a plain place key: the staged terminal trades places with that place's, as in the Hammerspoon layout picker. While it waits, the stage's head says what to press; Esc cancels, any other key cancels and does what it always does; no timeout.
- The key strip is one line naming each kind of key once (N for any place's number key), shown until hidden, toggled by one key. Where it has no room, it drops whole entries, the least needed first (what N is, update, restart, the pin, Opt's card, a new terminal, close, move, Ctrl + Tab, Ctrl + Return, a click, staging), never cutting one mid-word; the hide key always stays.
- The stage's head is one line too: the place, the name, the state, the warmth in words, what a restart would bring in short ("restart for 2.1.348", the whole reason in its title, as on a card), and at its right what is being done ("Typing into freyja-docs · Ctrl + Return: stage", a waiting move, an armed key). Where it has no room, parts go whole, the least needed first (the restart, the key that stages, the warmth's words, the state), never cut mid-word; what is being done stays, an armed key's text cut at its end as a last resort, its key leading.
- What a warmth dot or a pin means shows at once on hover, in a tip drawn by the page in the window's own style; a native title waits about a second before it shows anything.
- The key log (`--log-keys`) is a test aid and goes to its file only, named as the strip names keys.
- Nothing moves on its own: guidance sits in the stage's head, nothing pulses, and an unchanged poll draws nothing. The one exception is a card changing group, which is what grouping by warmth is for; it waits until the new group has held and nobody is typing into a card or reaching for one, and it jumps rather than slides.
- Restore saves enough state to bring sessions back by command or with Claude's help.
- Restore is a command, not run on start.
- A session that never sent a message comes back under its own id, without history.
- A session ended in its terminal (/exit, Ctrl+C twice) leaves the terminal a shell, which comes back as a shell; a closed terminal comes back only when asked for by id.
- An editor runs as configured; a file changing under it is the editor config's job.
- An editor in a terminal is known by its process and its command line (`lib/editor.mjs`): vim or nvim as the shell's own child, its first argument that is no option, against its directory. It has no hook or record of its own to say what it opened, as a session has. A restore opens that file again, not one switched to with `:e`.
- Places follow the number row, 1 to 9 and then 0 (Ctrl + *), the tenth; past it, places have no key and count on from 11. The key left of the place keys takes the strip (Ctrl + &).
- A card's state comes from the session's own hooks. The screen decides before the first hook, and where no hook reports (a prompt denied or answered before its tool ends, Esc in a turn) once it has held for a second. Answering from a card still reads the screen first.
- Hooks come in as a plugin (`--plugin-dir`), not `--settings`: a second `--settings` replaces the first whole, and the owner's `claude` wrapper passes one.
- Every place holds a terminal. A Claude Code session starts as a terminal starts one: the login shell, interactive, runs `claude "$@"`, so the shell profile and its wrapper apply, and then stays as the terminal's shell. Nothing seat-specific is in the repo.
- A session typed in a terminal is known by its hooks, not by reading command lines: the owner's wrapper adds the plugin when `$DESK_SURFACE_PLUGIN` is set, which the desk sets for each terminal's shell (after the scrub of `DESK_*`), and never inside a Claude Code session (`CLAUDECODE`), whose hooks would report into the slot of the one that started it. Outside the desk the wrapper passes what it always did.
- A session has left its terminal when no claude process has been under the terminal's shell for two seconds while the shell lives, looked for every other second and at once after its SessionEnd hook. A shell that ends with claude still in it (a lost holder, a logout) brings the session back.
- Cmd+T and Cmd+W are a terminal app's tab keys: a new terminal in the staged terminal's folder, starting nothing (the account and folder are the owner's to choose by typing `claude` or `claude-work`); closing arms on the first press, as restart and update do, but on the same chord again rather than a plain letter.
- The window opens where it was, on that screen, kept inside it; on the primary screen when that screen is gone. `--size` overrides.
- After a restore the window shows one line, until clicked away: what came back where, what did not and why, what was lost.
- A terminal with only a shell comes back in the directory it was last in, and loses what ran in it.
- The stage's look is read from the Ghostty config when the window's page loads (`lib/ghostty.mjs`): font, size and features, `font-thicken`, the theme's colours from Ghostty's own themes folder (today's Gruvbox when it is not found), cursor, padding, copy-on-select, `bell-features` and `mouse-scroll-multiplier`. Keybinds and the rest are not read; the window's keys are its own.
- Text is drawn without Chromium's font smoothing, which thickens every stroke, unless `font-thicken` asks for it: Ghostty draws without it by default. At the same font and 13 pt cell (8 by 16 px), Chromium's default drew about 40% more ink per line than CoreText without smoothing; without it the two are within 2%, at 1x and on Retina alike.
- The wheel and the trackpad scroll as Ghostty counts them (`lib/input.mjs`): a wheel tick is three rows however slowly it turns, a trackpad a row per cell height of travel on Retina and per half of one at 1x, each row a wheel report to Claude Code, an arrow key to a program on the alternate screen that did not ask for the mouse, or a row of scrollback. xterm.js's own count sends one wheel report per event however far it moves and damps small moves to under a third, so a slow tick sent nothing, and 120 px of trackpad two rows where Ghostty scrolls 7 (Retina) to 15 (1x). Each gesture's numbers are logged (`wheel`), what the device sent and the rows it made.
- Shift + Return sends `CSI 13;2u` to a terminal running Claude Code, what Ghostty sends once Claude Code turns the kitty keyboard protocol on, and which it reads with the protocol off too; xterm.js has no such protocol and sends Return, which submits. A shell and an editor get Return, as from Ghostty with the protocol off.
- Esc sends `CSI 27u` to a terminal running Claude Code, as Ghostty does with the kitty protocol on, and as Claude Code reads it with the protocol off: a bare ESC with a key right behind it reads as Alt + that key, so Esc then b, typed fast in the prompt's vim mode, stayed in insert mode and moved a word. It interrupts a turn, rewinds on a second press and closes a dialog as ESC does; an editor Claude Code opens in its terminal gets it too, and nvim reads it as Esc. A shell and an editor in their own terminal get ESC.
- A link opens on Cmd + click, as in Ghostty, and without xterm.js's own confirm: OSC 8 links through xterm.js's `linkHandler`, URLs in plain text through `@xterm/addon-web-links`; the main process opens it with `shell.openExternal` when it is http, https or mailto (`lib/input.mjs`, `openable`), never a file or an app's scheme a session's output could name. A plain click stays the terminal's or the card's, but for Claude Code (below). The pointer shows over a link while Cmd is held, and always where a plain click opens it; the hover underline is xterm.js's own and shows either way. Each open is logged by scheme and host (`link-open`), never the rest of the link.
- A plain click on a link opens it in a terminal running Claude Code with the mouse on (its fullscreen mode, `CLAUDE_CODE_NO_FLICKER=1`), and on a link in the card of one typed into, as in Ghostty. There it is Claude Code that opens it: it takes the click report and runs `open`, but only in a terminal it knows by `$TERM_PROGRAM`; in a desk terminal, which sets none, it leaves links to the terminal, as it does in VS Code's. The desk does not claim to be Ghostty for it, which would change more than links. A click on a card not typed into only types into it.
- A drop types what Ghostty 1.4 types (`lib/input.mjs`, `dropText`): each file's path with a backslash before every character a shell reads specially (space, quotes, brackets, `\ ! # $ & ; | * ? < >` and tab), several joined by one space with none after the last, dropped text as it is; and it goes in as a paste, bracketed when the program asked for that, so Claude Code attaches an image whose path is dropped, as from Ghostty. It goes to the session under the drop: the staged one on the stage, a card's on its card. A card not typed into stays so, and says what was dropped in until it is typed into or staged: a drop from Finder leaves the window unfocused, so the click that follows types into that card instead of ending it. Nothing dropped is opened, and the window never navigates. The page reads a file's path through the preload (`webUtils.getPathForFile`) and stays sandboxed. Each drop is logged by count and place, never its paths.
- A click in the card column acts on the card it was pressed on, taken at the release, and the second click of a double click acts on none (`lib/input.mjs`, `clickTarget`). A click changes which card is typed into, and the column's heights with it, so the card under the pointer can be another by the next press; and the column is drawn anew whenever a card's text changes, which can replace the card pressed before the release. Taken from the browser's own click, a press low in a card could type into the card that had slid under it.
- A card is typed into by clicking it, not staged: its session's own terminal in the page, laid out unseen under the stage, takes the typing, so keys are encoded for that session's modes, and the card shows that terminal's screen as it changes, drawn for the card (below). The stage keeps showing what it showed. The window's keys still act on the staged session; staging anything or a click on the stage ends it, and a click on the card typed into keeps it, as a click on the stage keeps the typing there: a click that ended it took the card's room away, so the card below grew under the pointer and seemed to have opened. A card answer and an automatic restart keep off the session typed into, as off the staged one; typing to it is held during a restart as on the stage, counted in the log when it ends (`card-typing`), and typing to neither is dropped, with why.
- A card that shows its terminal's screen draws it as the stage does: each cell in the stage's theme, with its colours (the 256 and RGB) and attributes (bold, dim, inverse, underline), so Claude Code's grey band behind a message of yours shows in a card too (`lib/cells.mjs`). Every terminal has the same theme, on the stage or off it; which one takes the typing shows by the outline alone, and nothing is dimmed.
- A terminal whose card shows its screen is sized to the card (`lib/stage.mjs`, `ptySize`): a shell or an editor whenever it sits in a card, a Claude Code session while its card is typed into, pinned or running; on the stage, it takes the stage's size again. The page measures a card only while it shows its screen, and a measured card is the size. An editor at the stage's size, shown in a narrower card, had its wrapped lines broken again at the card's edge and a block of empty rows above them; drawn for the card, it wraps where the card does and fills it from the top. A session's card at rest keeps its summary, and its pty the stage's size. A running session read at its card's size still has its prompt box, which Claude Code keeps at the bottom, so the screen's part in its state holds; a dialog taller than the card is cut, and a card answer (`cli.mjs answer`), which reads the dialog first, refuses it then. The page measures each card once its layout settles, and the window sends the sizes once it has (`pty-size` in the log names the ptys that changed). A window replays a terminal's ring at the sizes it was written at, as far as the server saw them (`ringSizes`), since a shell's prompt, redrawn at every resize, garbled when the whole ring was replayed at the last size.
- A terminal changing size shows its last frame until its program has drawn at the new size, on the stage and in a card (`app/renderer.js`, `holding`): a card that comes to show its screen stays empty until its pty has taken the card's size, a card resized keeps its last frame, and a terminal staged at its card's size is laid out unseen, taking the typing, while the one staged before stays shown, each until the program has written since the resize, or a few hundred ms. The page's terminals take their sizes before the ptys do, so the redraw lands at its size. Each step between used to be a frame of its own, the stage's size drawn in a card, rows squeezed over one another, the old screen cut to the new size, which flashed at every change of typing or staging. A card is redrawn only where its drawing changed, so a live view is the same element from draw to draw.
- A bell in a terminal (a `[needs-you]`, a permission prompt) does what `bell-features` says, as a Ghostty tab would: `attention` bounces the Dock icon once while the window is not focused, `title` puts 🔔 ahead of the window's title, `system` plays the alert sound; `audio` and `border` are not read. A terminal off the stage that rang has its card marked with 🔔 until it is staged, and the Dock badge counts the marked cards, and the staged session when it rang while the window was not focused, until it is. Nothing comes forward or takes focus.
- Ligatures come through `@xterm/addon-ligatures`, a self-contained ES module in the sandboxed page, loaded when the font features leave calt or liga on; its character joiner is xterm.js proposed API, hence `allowProposedApi`.
- Every terminal, the page's and the server's headless ones, counts character widths as Claude Code does, through `@xterm/addon-unicode-graphemes` (Unicode 15 with grapheme clusters): an emoji with VS16 (⚠️, ❤️), a skin tone, a flag and a ZWJ family each take two cells. xterm.js's own Unicode 6 widths put these in fewer cells than Claude Code moves past, so text it placed after one by column landed in the wrong cells ("u sers", "athe"); Unicode 11 still gives VS16 and ZWJ sequences too few. Read off Claude Code's prompt box: each typed after a letter, and a letter after it (`test/widths.test.mjs`).
- The server, holder and hooks run under node, never Electron: under Electron each hook outlived its event and every one waited out its timeout. The window asks the login shell for node, as a terminal would find it.
- A session runs elsewhere when a live process has it in `<seat>/sessions/<pid>.json`, Claude Code's own record, which also covers plain `claude`, `-c` and the picker. `open --resume` and `restore` refuse while one does; no command line is read to find a session. A restart reads its claude's only for the flags a resume carries (`session-stale.sh --flags`).
- One server per state dir: a second one refuses to start and says so.
- What the desk starts gets the environment a fresh login shell would, never its starter's (`restore` may run inside a Claude Code session, on another seat): who and where the user is, the locale, the agent socket and the system PATH are kept, the login shell sets the rest, and `env` in `launch.json` and what a saved session set come back on top (`lib/launch.mjs`, `loginBase`). A clean base rather than a list of variables to strip, which would grow with every account variable.
- A screen rebuilt from a trimmed ring is redrawn with a resize there and back, when the server attaches and when a window starts watching.
- The log records what happened, never what was typed: a reply by its length, a dropped key by its count.
- New code comes in part by part, each part known by the files it loads and the package versions pinned (`lib/update.mjs`). The holder is never restarted with the rest, since every session goes with it: only on its own confirmation, which repeats the cost and asks once more while a session is mid-turn or asking.
- New code is noticed by hashing what each part loads against the checkout every five seconds, not by a file watch: one poll covers every part and the package versions, and a pull that lands many files is seen once.
- New code applies on its own when nothing is lost and nobody is interrupted (`lib/update.mjs`, `auto`): only the server and the window's page, which restart and reload in place under sessions that keep running; only while the window is not focused and unused for a few minutes, since a reload redraws what someone may be reading; only committed code that has sat a minute, so an edit in progress in the checkout or a pull still landing is never taken in. The server decides, as it runs with or without a window, from the focus and last use the window reports with each poll, and runs `update --auto`. A window that would start again waits for the key: Electron orders a window it shows in front of other apps' (`showInactive`), and nothing puts it back behind them. npm ci waits too, since it closes the window and goes to the network; the holder is never automatic.
- The update line sits ahead of the key strip, in the footer's one row, so showing it resizes no terminal; the strip gives way to it.
- A hook's line only gains fields, so a server one version older or newer reads it.
- Restart and update are armed keys: Cmd + r, then r; Cmd + u, then u, or h for the holder's confirmation. Anything else cancels, as a move does.
- A session restarts on its own only with a reason from `session-stale.sh`, after an hour idle at its prompt, off the stage, untyped in and with nothing asked or running behind it, looked at again just before the signal; one at a time, at most once in six hours, never for the desk's own code.
- A restart ends only claude and leaves the terminal's shell, which resumes it from a marker (the `claude` function's own, `lib/restart.mjs`): a terminal's shell is the owner's, with what was typed into it. So a changed shell file is no reason for a restart in the desk, offered or automatic: the resume runs in a shell that does not read its files again. A new slot (Cmd+T) takes the change in.
- One window per state dir; opening it again brings the open one forward.
- On every change of layout (the window's size, the stage, the cards, a new terminal, a page load) the window sends every terminal its size, whatever it sent before, and the server skips one already at it. A window that only sent what changed by its own record left a pty resized behind its back (by another window, or a lost resize) wrong through reloads and resizes alike. A screenshot run refuses a desk a window is open on, since it would stage, resize and poll as that window's rival; it says so in its hello, and the server keeps it apart from a real window.
- Text in the card column is selected by the page, not the browser (`app/renderer.js`, `startSelect`): the browser's own selection starts with a press that takes the focus off the terminal taking the typing, so what was typed or pasted after selecting in a card went nowhere, and Cmd + c went to that terminal's xterm.js, which put its own empty selection on the clipboard. A press in the column keeps the focus where it is, a selection made with the focus there leaves it there, and Cmd + c with text selected in a card copies that text, each row without its trailing blanks. A live view holding the selection is not redrawn until the selection goes, which would take it away. A screenshot run logs a copy (`copy`, by its length) and leaves the clipboard alone, but for its `--clipboard` check, which puts it back.
- Cmd + f searches a terminal's buffer as xterm.js holds it in the page (`@xterm/addon-search`). A program on the alternate screen, as Claude Code is with `CLAUDE_CODE_NO_FLICKER=1` and an editor always is, has no scrollback there: only what its screen shows is found. A shell's 5000 lines of scrollback are all found. A find's match is selected to be shown, and is not copied for copy-on-select.

## Later

- Images and HTML shown in the window (screenshots at least), as Claude Code on mobile shows them. An option, not a plan: HTML in Chrome beside the window is usually better.
