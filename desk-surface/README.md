# Desk surface

One window over Claude Code sessions hosted in ptys: the session in focus on the stage, the rest as numbered cards.

- `holder.mjs` keeps the ptys; `server.mjs` reads screens and hooks, types answers and keeps `restore.json`; `app/` is the Electron window.
- Everything that knows Claude Code's screen, hooks, transcripts and flags is in `lib/claude.mjs`; how a session or shell is started is `lib/launch.mjs`.

## Run

```
npm install && npm test
node measure/desk-scratch.mjs start --dir /tmp/desk   # scratch sessions and notes
node_modules/.bin/electron app/main.mjs --dir /tmp/desk
node measure/desk-scratch.mjs stop --dir /tmp/desk
```

For real use, leave out `--dir`: the state dir is then `~/.local/state/desk-surface` (under `$XDG_STATE_HOME` when set), which survives a restart.

```
node_modules/.bin/electron app/main.mjs
node cli.mjs open --cwd <dir> --seat <config dir> [--resume <session id>]   # a Claude Code session
node cli.mjs shell --cwd <dir>                                              # a plain shell
```

The notes file is `$DESK_SURFACE_NOTES`, else `file` in `<dir>/notes.json`. The shell sessions start in is `shell` in `<dir>/launch.json`, else `$SHELL`.

## After a crash or a restart

`node cli.mjs restore --dir <dir>` starts the server and brings back every session and plain shell in `<dir>/restore.json`, with its unsent text, and prints the account the window then shows. By hand, or with Claude reading that file: in the session's `cwd`, with `CLAUDE_CONFIG_DIR` set to its `seat`, run `claude --resume <sessionId>` (or `--session-id <sessionId>` when it never sent a message), then paste `unsent`. The fields are described in `lib/restore.mjs`.

## Decisions

- Notes are a session: the editor on a notes file, pinned at the bottom right as place 0, stageable. When the editor quits, the stage goes back to what it held and the editor starts again.
- A move is Cmd + m, then a plain slot key: the staged session trades places with that slot, as in the Hammerspoon layout picker. While it waits, the stage's head says what to press; Esc cancels, the notes key moves nothing, any other key cancels and does what it always does; no timeout.
- The key strip is one line naming each kind of key once (N for any place's number key), shown until hidden, toggled by one key; a narrow window clips it.
- The key log (`--log-keys`) is a test aid and goes to its file only, named as the strip names keys.
- Nothing moves on its own: guidance sits in the stage's head, nothing pulses, and an unchanged poll draws nothing.
- Restore saves enough state to bring sessions back by command or with Claude's help.
- Restore is a command, not run on start.
- A session that never sent a message comes back under its own id, without history.
- Sessions ended with /exit or closed from the desk come back only when asked for by id.
- The editor runs as configured; a notes file changing under it is the editor config's job.
- Sessions hold places 1 to 9; the notes are place 0, on the key that gives 0 with Shift (Ctrl + *). The key left of the slot keys takes the strip (Ctrl + &).
- A card's state comes from the session's own hooks. The screen decides before the first hook, and where no hook reports (a prompt denied or answered before its tool ends, Esc in a turn) once it has held for a second. Answering from a card still reads the screen first.
- Hooks come in as a plugin (`--plugin-dir`), not `--settings`: a second `--settings` replaces the first whole, and the owner's `claude` wrapper passes one.
- A Claude Code session starts as a terminal starts one: the login shell, interactive, runs `claude "$@"`, so the shell profile and its wrapper apply. Nothing seat-specific is in the repo.
- The window opens where it was, on that screen, kept inside it; on the primary screen when that screen is gone. `--size` overrides.
- After a restore the window shows one line, until clicked away: what came back where, what did not and why, what was lost.
- A plain shell is opened by command, comes back in the directory it was last in, and loses what ran in it.

## Restore

What bringing things back should do, and where it stands. Evidence is the named `measure/` script's run.

1. **The app owns placement** (places, stage, window and screen), saved continuously and restored exactly. *Met off screen*: places and stage are saved on every change and sessions come back into their places (`full-restore.mjs`). The window's bounds and screen are saved as it moves and it opens there again, on the saved screen, fitted to it, or on the primary screen when that one is gone (`app/main.mjs --placement`, `test/placement.test.mjs`). Not yet seen with a visible window across a real restart.
2. **Everything hosted comes back**, the notes and plain shells included. *Partly met*: a plain shell comes back in the directory it was last in (`full-restore.mjs --shell`: both rounds). The editor restarts with the server, on the file (`notes.mjs`: back in 0.7 s), but behind a swap-file prompt, with the unsaved line lost; the restore account names the prompt.
3. **Closed on purpose stays closed; stopped for a restart or crashed comes back**, recorded at the moment it ends. *Met*: the server records each exit as it happens; /exit (code 0) and closing from the desk stay closed, while SIGTERM at a logout (143, also through the shell) and a lost holder come back (`full-restore.mjs`).
4. **A server restart doesn't need sessions idle; a holder restart says plainly what is lost.** *Met*: a server killed mid-turn leaves every session running, typing again in 3.9 s (`restore.mjs`). With the holder gone the window says how many stopped, what each lost (a turn in progress, a pending prompt or question, from the last state its hooks reported), whose unsent text goes back, and the command (`full-restore.mjs --shell`).
5. **After any restore, a one-line account** of what came back where, what didn't and why. *Met*: the window shows it until clicked away, and `cli.mjs restore` prints it: places, text put back, what was refused and why, what was lost (`full-restore.mjs --shell`: all six back in 6.3 s and 5.2 s).

The state dir defaults to `~/.local/state/desk-surface`, which a restart leaves alone. A real restart has not been run.
