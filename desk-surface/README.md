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

- Notes are a session: the editor on a notes file, pinned at the bottom right, stageable. When the editor quits, the stage goes back to what it held and the editor starts again.
- After the first swap key the window says what to press next, and Esc cancels.
- The key strip is shown until hidden, toggled by one key.
- Restore saves enough state to bring sessions back by command or with Claude's help.
- Restore is a command, not run on start.
- A session that never sent a message comes back under its own id, without history.
- Sessions ended with /exit or closed from the desk come back only when asked for by id.
- The editor runs as configured; a notes file changing under it is the editor config's job.
- The keys beside the slot keys take the notes (Ctrl + #) and the strip (Ctrl + &).
- While a swap waits, any slot key finishes it and any other key cancels it.
