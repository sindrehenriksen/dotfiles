# Desk surface

One window over Claude Code sessions hosted in ptys: the session in focus on the stage, the rest as numbered cards.

- `holder.mjs` keeps the ptys; `server.mjs` reads screens, types answers and keeps `restore.json`; `app/` is the Electron window.
- Everything that knows Claude Code's screen, transcripts and flags is in `lib/claude.mjs`.

## Run

```
npm install && npm test
node measure/desk-scratch.mjs start --dir /tmp/desk   # scratch sessions and notes
node_modules/.bin/electron app/main.mjs --dir /tmp/desk
node measure/desk-scratch.mjs stop --dir /tmp/desk
```

The notes file is `$DESK_SURFACE_NOTES`, else `file` in `<dir>/notes.json`.

## After a crash or a restart

`node cli.mjs restore --dir <dir>` starts the server and brings back every session in `<dir>/restore.json`, with its unsent text. By hand, or with Claude reading that file: in the session's `cwd`, with `CLAUDE_CONFIG_DIR` set to its `seat`, run `claude --resume <sessionId>` (or `--session-id <sessionId>` when it never sent a message), then paste `unsent`. The fields are described in `lib/restore.mjs`.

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
