# Desk surface

One window over many terminals. The one in focus is large, on the **stage** at the left, and every terminal has a numbered **place**. The window has two views of them, and Cmd + o goes from one to the other:

- **topics**, the default: the terminals on one line over the stage, and the work under way by topic beside it ("The topics");
- **cards**: every terminal as a **card** in the column at the right. An open card shows its terminal's screen and can be typed into.

Under the stage, in both, are **tiles** with a dashboard's figures and the Claude accounts' usage.

A terminal runs a Claude Code session ("session" below means one of those), an editor on a file, or a plain shell. A "seat" is a Claude Code config dir, such as `~/.claude`.

Three processes share the work:

- the **holder** (`holder.mjs`) keeps the terminals' processes running, and does nothing else;
- the **server** (`server.mjs`) reads the screens and hooks, types answers, and keeps the file a restore reads;
- the **window** (`app/`) is Electron: a main process, and the page that draws.

What knows Claude Code's screen, hooks, transcripts and flags is in `lib/claude.mjs`. How a session or a shell is started is in `lib/launch.mjs`.

## Run

`setup.sh` installs it: `npm ci` in the main dotfiles checkout, then on macOS `launcher/make-app.sh`, which puts "Desk Surface.app" in `~/Applications`. Cmd + Space and its name opens the window, or brings the open one forward. Linux is under "On Linux" below. Real use never runs from a worktree.

```
node cli.mjs window --focus     # open the window, or bring it forward
node cli.mjs open --cwd <dir> --seat <config dir> [--name <n>] [--prompt <p>] [--resume <session id>]
                                # a session in a new terminal
node cli.mjs shell --cwd <dir>  # a new terminal, starting nothing
node cli.mjs list               # what runs, by desk id
node cli.mjs kill --id <id>     # close a terminal, as Cmd + w twice does
node cli.mjs stop               # end every session, the holder and the server
node cli.mjs restore            # bring back what is stopped
node cli.mjs log [--n 40]       # the last events
```

The rest of the commands are listed at the top of `cli.mjs`.

**Closing the window** (Cmd + q) ends nothing. The sessions run on under the holder, and the window shows them again when it opens. `stop` does end them; the window then offers to bring them back.

**The state dir** holds everything the desk saves. It is `~/.local/state/desk-surface`, or `$DESK_SURFACE_DIR`, or under `$XDG_STATE_HOME` when that is set. Every command takes `--dir <dir>` for another one, written `<dir>` below. A second desk has its own ("A second desk").

**Trying a change** is done on scratch sessions in a state dir of their own:

```
npm ci && npm test
node measure/desk-scratch.mjs start --dir /tmp/desk
node_modules/.bin/electron app/main.mjs --dir /tmp/desk
node measure/desk-scratch.mjs stop --dir /tmp/desk
```

A screenshot run (`--shot`; `app/main.mjs` has its flags) and the `measure/` scripts refuse the state dir of a desk in real use, because a second window resizes the terminals being worked in.

### On Linux

Built for Ubuntu with GNOME on Wayland, and the keyboard setup in `linux/`. `install_symlinks.sh` places the launcher, "Desk Surface" in the overview (Super + Space), and `sudo linux/setup-desk-surface.sh`, once, the AppArmor profile without which Ubuntu does not let the window start. The profile names the main checkout only, so a test run in a worktree takes `ELECTRON_DISABLE_SANDBOX=1`.

- Cmd is Super and Opt is Alt, and the window's own texts say so. `linux/xremap.yml` passes Super through to the window by its name, `desk-surface`, and `linux/gnome-shortcuts.sh` frees the chords GNOME would take, Super + a (its app grid) among them. For Super + o that takes effect at the next log-in, since GNOME's rotation lock keeps its old key until then.
- Caps chords do nothing in the desk (`docs/keyboard.md`, "Parity"): pins and the topics' list are clicked. Super + click is GNOME's, to move a window, so Cmd + click opens no link; a plain click does in Claude Code.
- Text is a point smaller than in Ghostty, 16 px for its 13 points; `fontSize` ("Settings") changes it.
- Marked text is copied in nvim too, where nvim does the marking (`nvim/lua/desk/surface.lua`). A program can copy with OSC 52, as in Ghostty, but not read the clipboard.
- A picture is pasted with Ctrl + v, which Claude Code reads itself. Cmd + v pastes text.
- Super + q locks the screen. The window is closed by its button or Alt + F4.
- Wayland lets no program place its own window: it opens at its last size in the middle of a screen, and the layout picker places it (`docs/window-layout.md`). `show`, and `window` from a shell, cannot bring it forward; the overview and the dock can.
- Each terminal runs in a systemd scope with the memory limit in the Ghostty config, as a Ghostty tab does (`lib/launch.mjs`, `scoped`).
- A bell counts on the dock's icon and bounces nothing.

### A second desk

One more desk beside the default one, open at the same time, for the sessions of one folder. It has its own notes, terminals, settings, log, window, name and dock icon. Linux only.

```
node ~/dotfiles/desk-surface/cli.mjs add --name Harbour --folder ~/harbour --notes ~/harbour/notes.md [--color '#d3869b']
```

"Desk Harbour" is then in the overview. `--color` is the icon's. The command writes the state dir, `~/.local/state/desk-surface-harbour`, and `~/.local/share/applications/desk-surface-harbour.desktop`, and nothing in this repo. Run again with the same name, it changes what is given and keeps the rest. A new desk starts on the default settings, so copy over what you want from the other's `settings.json`.

- **A new terminal** from `open` or `shell` goes to the desk whose folder holds its `--cwd`, else to the default one, whichever desk the command is run in.
- **A session** given by its id to `where`, `show` or `restart` is found in whichever desk has it, and so are those that `claude/restart-session.sh`, `move-session-seat.sh`, `reopen-sessions.sh` and nvim's jump look for.
- **Every other command** is about the desk it is run in, and outside a desk about the default one. `--dir` names another, and holds for the commands above too. Desk ids are each desk's own.
- **New code** is taken in by each desk for itself. They share `node_modules`, so an update of the dependencies in one closes the other's window for a moment too. The other's terminals and server run on, and its own update line says if its server should restart. Only one update installs at a time.

To remove it: `node cli.mjs stop --dir <dir>`, close its window, then delete the state dir and the `.desktop` file.

### Moving a session in or out

In: end it where it runs (`/exit`; `/status` shows its session id), then `node cli.mjs open --cwd <its dir> --seat <its config dir> --resume <session id>`. This refuses while a process is still on that session. `claude --resume <session id>` typed in a desk terminal works too, with `CLAUDE_CONFIG_DIR` set when it is not on the default account.

Out: while it still runs in the desk, read its `cwd`, `seat` and `sessionId` from `<dir>/restore.json`. End it with `/exit`, then in the other terminal, in that `cwd`, run `CLAUDE_CONFIG_DIR=<seat> claude --resume <sessionId>`. A session ended this way is not brought back by a restore.

## Settings

`<dir>/settings.json` is read on each use, so a change needs no restart.

| Setting | Default | What it does |
| --- | --- | --- |
| `autoUpdate` | `true` | new desk code applies on its own ("Taking in new code") |
| `autoUpdateQuietMinutes` | 5 | how long the window must have been left alone first |
| `autoRestart` | `true` | sessions and editors restart on their own when out of date |
| `autoRestartIdleMinutes` | 60 | how long a session must have been idle first |
| `editorRestartQuietMinutes` | 5 | how long an editor must have been left alone first |
| `staleCheckSeconds` | 60 | how often terminals are checked for being out of date |
| `terminalImages` | `false` | small previews of pasted pictures ("Terminals") |
| `dashboardSource` | none | where the dashboard comes from ("Tiles") |
| `dashboardEverySeconds` | 60 | how often it is read |
| `alerts` | none | alerts read from Slack ("Tiles") |
| `overview` | none | the file the topics view shows ("The topics") |
| `fontSize` | Ghostty's, less one on Linux | the terminals' text size in points, as in Ghostty's `font-size`: `13`, from 4 to 72. The open window follows within seconds |
| `cloudSessions` | none | cloud sessions shown as terminals of their own ("Cloud sessions") |
| `signature` | none | the HTML file that goes under a mail ("Messages") |
| `hideNamePrefix` | none | a start of session names that the window leaves off where it draws them: with `"harbour-"`, `harbour-main` reads `main`. The name itself stays whole everywhere else. Two open sessions that would read alike both show in full |

`<dir>/launch.json` says how terminals start: `shell` (else `$SHELL`), `env` for every process started, and `args` for every `claude` the desk starts. A terminal gets the environment of a fresh login shell, with `env` on top.

`<dir>/notes.json` names the notes in `file`; `$DESK_SURFACE_NOTES` goes first. A state dir's first start opens an editor on that file. From then on it is a terminal like any other.

The font, its size (unless `fontSize` is set), colours, cursor, padding, copy-on-select, bell and scroll speed come from the Ghostty config, read each time the page loads (`lib/ghostty.mjs`). Ghostty's keybinds are not read. Times follow the Mac's own 12- or 24-hour clock, or GNOME's.

## Keys

These are the window's own keys. Every other press goes to the terminal being typed into: the one on the stage, or a card's. The tables say what a key does in the cards view; what differs in the topics view follows them.

N is a place's key. On Programmer Dvorak it is the key whose Shift gives that digit: 1 to 9, then 0 for the tenth (`lib/keys.mjs`). Places from 11 up have no key. Caps is held as a modifier by Hammerspoon (`hammerspoon/init.lua`, `DeskKeys`). When Hammerspoon is installed and has not run for 15 seconds, a warning under the seats' line says so and how to start it, until it is back ("Tiles"; `lib/hammerspoon.mjs`).

A key in two steps waits as long as it takes. Esc cancels it. Any other key cancels it too, and then does what it always does.

**Going to a terminal**

| Keys | What they do |
| --- | --- |
| Ctrl + N | put that terminal on the stage |
| Click a closed card, or an open card's head | the same |
| Opt + N | type into that terminal where it is; its card opens while typed into. On the card already typed into, pin or unpin it |
| Click in an open card's terminal | type into it there. The first click does only that; later ones reach the program |
| Click the stage | type on the stage again |
| Ctrl + Tab, Ctrl + Shift + Tab | type into the next or previous terminal: the stage, then the cards top to bottom, then round again. With a second stage, only the stage and the pinned cards |
| Caps + h, t, n, s | type into the terminal in that direction: s from the stage to the cards, t and n up and down the cards, h back to the stage. At the window's edge, the focus moves to the next window |
| Cmd + Shift + Return | put the card typed into on the stage. On the stage, bring back the terminal that was there before. With a second stage, a press on either swaps the two |
| Caps + p | from any app: bring the window forward and open the notes' review of staged suggestions (`docs/desk.md`, "The review"). With none waiting, the notes' card says so |

A click that brings the window forward from another app also does what it does in the window.

**Cards**

| Keys | What they do |
| --- | --- |
| Caps + Return | pin the card typed into, so it stays open when the typing leaves, or unpin it. On the stage, open or close the terminal that was there before |
| Click a card's pin | pin and open the card, or unpin and close it. The card typed into stays open until the typing leaves |
| Cmd + Return | make the card typed into the second stage, with the whole column to itself; again, from either stage, to end it. On the stage, it takes the card typed into last. From another card, that one takes over. Unpinning it ends it too |
| Caps + Shift + h, s | move the line between the stage and the cards a step. The width is the topics view's too |
| Caps + Shift + t, n | make the card typed into a step shorter or taller, three steps either way. Kept until the card closes |
| Cmd + m, then N | move the terminal typed into to place N, swapping with the one there |
| Drag a card's head onto another card | swap their places. Esc, or letting go elsewhere, leaves them |
| Caps + b | put 🔔 on the terminal typed into, to come back to later, or take it off. It also goes when a line is sent there with Return |

**Terminals**

| Keys | What they do |
| --- | --- |
| Cmd + t | a new terminal in the same folder as the one typed into, in the first empty place. Its card opens pinned, with the typing in it |
| Cmd + w, then Cmd + w | close the terminal typed into and end what runs there. The first press names it, and the draft that would be lost |
| Cmd + r, then r | restart the session or editor typed into. The first press says what that would lose. If it would lose something, r does nothing and Cmd + r again restarts |
| Cmd + r on a stopped terminal | bring back every stopped terminal; on one already on its way, the rest. Ctrl + N, Opt + N or a click brings back just that one |
| Cmd + u, then u | take in new desk code. The first press says what restarts |
| Cmd + u, then h, then h | restart the holder too, and with it every session. A third h is asked for while a session is busy |

**Text**

| Keys | What they do |
| --- | --- |
| Cmd + c, Cmd + v | copy and paste |
| Shift + Return | a newline in Claude Code's prompt; Return elsewhere |
| Drag, double click, triple click | select text, a word, a row, on the stage or in a card, without moving the typing |
| Wheel or trackpad over an open card | scroll it as the stage scrolls, without moving the typing |
| Cmd + click a link | open it, for http, https and mailto. A plain click does it in Claude Code, on the stage and in the card typed into |
| Drop files | type their paths into the terminal under the pointer, as Ghostty does. A card not typed into says what it got |
| Cmd + f | find in the terminal typed into. Enter is the next match, Shift + Enter the one before, Esc closes |
| Cmd + Shift + s | search every terminal. Up and Down pick a match, Enter or a click goes to it |

Both searches see what the terminal holds. For a shell that is 5,000 lines back. For Claude Code and an editor it is only what is on the screen.

**Messages** ("Messages" below)

| Keys | What they do |
| --- | --- |
| Cmd + n | open the first message ready to send, then the next, with the typing in it, in either view |
| i, or a click in the text | edit it in nvim, typing where the text goes on. Cmd + s, `:q`, `:wq` and `ZZ` keep the edit; `:q!` and `ZQ` drop it, what `:w` saved too |
| Cmd + d | place it as a draft in Slack or Gmail. After no answer it asks first, and Return says yes |
| Cmd + z, Cmd + Shift + z | go back a version, and forward again: the owner's own edits, dropped ones too, and what sessions changed. After a discard, Cmd + z brings the message back |
| Cmd + Backspace | discard it; on one discarded or placed, take it off the list |
| o | show or hide what the session took out, where it stood |
| j, k, Ctrl + d, Ctrl + u, Space, PageDown, g, G | scroll it |
| l | open its channel or thread, or the draft once it is placed |
| t | after no answer: it is there |
| Tab | go through its buttons and links. A link's target shows here and under the pointer |
| Esc | close it. In the second after an edit ends it does nothing, since it was meant for nvim |

All but Cmd + n work only while the typing is in the message. A sentence typed there by mistake changes nothing, unless it begins with i. From the first letter that is no key of an open message, or an i right after g, l, o or Space, only Esc and the chords that are not the message's own work until the typing has stopped for 0.7 s, and the message's top line says so.

A click on its row opens it and leaves the typing where it was; Caps + s, or a click in it, moves the typing there, and Caps + h moves it to the stage. From the topics' list, Return or a click opens it with the typing in it. Closing it gives the typing back to where it came from: the list, a card or the stage. On a big screen the list stays beside it, and Caps + s and h go through the stage, the message and the list.

**The window**

| Keys | What they do |
| --- | --- |
| Ctrl + & | show or hide the strip of keys at the bottom |
| Cmd + o, or the button at the bottom right | go to the other view; the choice is kept. A card typed into takes the stage in the topics view, so the typing stays with it, and is back in its place in the cards view unless another was staged |

**In the topics view** only the stage shows a terminal, so what reaches for a card reaches the stage:

| Keys | What differs |
| --- | --- |
| Ctrl + N, a click on a name on the top line or on what it asks, Opt + N | put that terminal on the stage |
| Ctrl + Tab, Ctrl + Shift + Tab | stage the next or previous place. With a card beside the stage, go round the stage and the cards |
| Cmd + Return | put the terminal staged before this one beside the stage, as the second stage, in the topics' place; again to end it |
| Caps + p | the notes' card takes the topics' place while typed into |
| Caps + s, Caps + h | from the stage into the topics' list, on the row marked last, and back. With a card beside the stage, to and from that. From the list, Caps + s goes to the next window |
| Caps + Return | pins a card beside the stage; with none, says pins are for the cards view |
| Caps + Shift + h, s | move the line between the stage and the topics a step. The stage is at most 150 columns wide, which it has from the start on a big screen, so there it only gets narrower |
| Caps + Shift + t, n | say that heights are for the cards view |
| Cmd + t | the new terminal takes the stage |
| Drag a name on the top line | onto another, to swap their places |
| Drop files | on the stage or on a name |
| Cmd + Shift + s | a match in a terminal that is off the stage stages it |

**In the topics' list**, while it has the typing, no key reaches a terminal. A line under the list names the keys that work on the marked row.

| Keys | What they do |
| --- | --- |
| Caps + t, n; Up, Down; k, j | mark the row above or below: what the sessions ask, what is due and the numbered questions, the topics and their parts, then the others, in the order they are on the screen. An open topic's parts come after its name, and an open row's link after it |
| gg, Shift + g | mark the first row or the last |
| Right, l | open the marked topic or the row that waits for the owner. It opens no link, message or session |
| Left, h | close the open row or topic the mark is on or in, the row first. The mark goes to the topic's name, or stays on the row |
| Esc | close what is open wherever the mark is, the row before its topic, with the mark as above. With nothing open, back to the stage |
| Ctrl + d, u | move half of what the list shows, down or up |
| Return | what a click there does: open or close a topic or a row that waits for the owner; on another part, open its link or go to its session; open a message; on what a session asks, go to that session |
| g | go to the row's session, or the topic's. Of several, the first that asks, else the first. It waits 0.3 s, since a word can begin with it |
| c | write a comment: put what the row is about (its title and topic, its state, its session or source, its link or key) in the prompt of the session on the stage, after any draft there, and type on from it. Nothing is sent. It works in Claude Code at its prompt, at work or not, and else says why |
| Caps + h, Tab, a click on the stage | back to the stage, whatever is open, which stays open. The other keys that go to a terminal, or to a search, leave the list too |

A sentence typed there by mistake goes to no terminal, unless it begins with c, which makes it a comment to the session on the stage. From the first letter that is no key of the list, or once a comment was refused, only Esc, which then leaves whatever is open, and the Caps chords work until the typing has stopped for 0.7 s, and the line under the list says so; the sentence's own Return does nothing even later. Letters typed within 0.7 s of a g that went to a session are dropped, which is said. An h or l it begins with may close or open something, and no more. The Esc or Return that left the list, held or pressed again within a second, does not reach the terminal. A list left with no rows keeps the typing until Esc.

Closing a card returns the typing to the stage, or to whichever of the two stages had it last. Closing the staged terminal puts place 1's on the stage, or the lowest place left when that is the one closing.

## Terminals

A terminal is a login shell, as a Ghostty tab is, and what runs in it decides its kind.

- **A session** is a `claude` typed at the prompt or started by the desk; both are treated alike. This relies on the `claude` function in `.shellrc`, which adds the desk's hooks. When Claude Code ends, the shell remains.
- **An editor** is vim or nvim typed at the prompt with a file. One that another program opened, such as git for a commit message, is not counted. When it quits, the shell remains.
- **A shell** is everything else.

**Cards.** In the cards view, an open card shows its terminal's screen. A closed one shows its head, and for a session the last message. A card is open while it is typed into or pinned. What runs in it makes no difference, except that sending a message from a session's card pins it. The open cards share the column's height. When there is no room for about twelve rows each, only the card typed into opens, and the pins are kept for later. A stopped terminal has no screen, so its card stays closed, pinned or not, and keeps no other from opening unless it is on its way back.

While no card is open, the closed ones divide the column by what their messages need: a short message is shown whole, the long ones share the rest evenly, and what no message needs stays empty at the bottom. Beside an open card, each has one line. Pointing at a message that is cut shows more of it.

A message arriving moves nothing: it is shown in the height its card has. The heights are set again when the column changes (a card staged, opened, closed or moved, the window resized), when a line such as a restart's note would push the last card out, when the window loses focus or is hidden, and after five minutes out of focus and unused.

Two things take the whole column, leaving the other cards their heads. One is the second stage; another card typed into then opens beside it. The other is the notes' card while its review is open and it is typed into, or pinned with no other card typed into.

**A card's head** shows the place, the name, the folder, the seat (`w1`, `w2`, `p`), and what the session is doing. `✎ draft` means text left in the prompt box. In a repo, the folder is the checkout's name and where below it the terminal is. Parts that do not fit are left out whole.

**The dot** says whether a session is running or its prompt cache is warm (`lib/heat.mjs`):

- filled green: a turn in progress, or a shell, subagent, wakeup or cron it started;
- amber: idle, and the next message still finds the prompt cache warm. The head says until when;
- a ring: idle and past that.

It does not see a background process started some other way than through Claude Code's tools.

**The bell.** A terminal that rings while out of sight gets 🔔 before its name until it is seen. The Dock badge counts them. What else a bell does follows Ghostty's `bell-features`: `attention` bounces the Dock icon, `title` marks the window's title, `system` plays the alert sound.

**A paste** of up to ten lines and 1,500 characters stays as text in Claude Code's prompt box. Claude Code alone folds anything over three lines or 800 characters into `[Pasted text]`. In a terminal of ten rows or fewer, it folds any paste with a newline.

**Pasted pictures** show as small previews with `"terminalImages": true`, as they do in Ghostty. A terminal takes the setting when it starts, or when its session is restarted. A dashed frame is a picture the desk no longer has. A new Claude Code may break this, since it rests on two undocumented variables (`lib/images.mjs`); the log then says `pictures-not-sent` or `picture-odd`.

## Taking in new code

The window compares its checkout with what is running every five seconds. When they differ, a line before the key strip says what changed, what taking it in costs, and which key does it.

| Part | What happens | Key |
| --- | --- | --- |
| window | the page reloads, or the window starts again when its main process changed | Cmd + u, u |
| server | restarts; every session keeps running | Cmd + u, u |
| dependencies | `npm ci`, then the window and the server start again ("A second desk" has what that does to another desk) | Cmd + u, u |
| holder, node-pty | every session restarts. History and drafts are kept; a turn in progress or a prompt waiting for an answer is lost | Cmd + u, h, h |
| Claude Code | each session on the old version restarts when idle (next section) | Cmd + r, r |

From a shell it is `node cli.mjs update`, with `--dry-run` to see what it would do and `--holder` for the holder.

What is typed while the server is away goes to the terminal it was typed into once the server is back, up to 4 KB and a minute old. The desk says when more than that was lost.

**On its own.** The server and the page apply without a key once the window has been out of focus and unused for five minutes, if the change is committed and a minute old. Nothing is lost. A change to the window's main process waits for the key, and the page with it. Dependencies and the holder always wait. The log says why an update waits (`auto-update-deferred`).

The server and the page must agree on how a terminal is drawn, and `COMPAT` in `lib/compat.mjs` is their shared version. Raise it with any change on one side that the other must follow. The server does not update alone past the page's version. If the two differ anyway, the line says the window needs Cmd + u, u.

## Restarting a session

Cmd + r, r, or `node cli.mjs restart --id <desk id>`, moves a session onto a new Claude Code. Only `claude` ends. The shell it was started from resumes it, so the shell's jobs and variables survive, and the session keeps its place, seat, flags and draft.

The first press lists everything a restart would lose now: a turn in progress, a question it waits at, queued messages, subagents, background shells, wakeups, and parts of the draft. If something new would be lost by the time it is confirmed, it asks again. The command refuses with the same list, and `--force` goes ahead. After a restart in the middle of a turn, the session goes on from its last finished step.

A session is refused outright when nothing could resume it: one started with a flag a resume cannot carry, or without the `claude` function. What is typed is dropped from when the restart ends the old `claude`, some seconds in, until the session is back, and the desk says so meanwhile.

**On its own.** A card says `restart for <version>` when a restart would bring in a new Claude Code or another account. Such a session restarts by itself after an hour at its prompt, if it is off the stage, has not been typed into, and would lose nothing. This happens to one session at a time, and to the same one at most every six hours. The card says so for an hour or until the next turn.

**Drafts come back whole** after a restart, and after a holder the desk itself stopped, long pastes and images included. The server asks Claude Code for the draft through its external editor key: `draft-editor.sh` is the session's `$VISUAL`, and otherwise opens the owner's own editor. The box blinks as this happens. The draft is kept in `<dir>/drafts/` meanwhile, readable by this user only. The limits:

- An image whose file is gone is marked `[Image #2 lost]`. A machine restart empties `/tmp`, where Claude Code keeps them.
- Two pastes with nothing between them come back as one.
- After a crash or a machine restart, only what the screen last showed comes back. Folded pastes are lost, and so is what a tall draft had out of view.
- The same holds for a session that did not hand its draft over, as with a permission prompt over it. The first press says so.
- Text that could not be put back stays on the card (`not put back: …`).

**An editor** restarts on its own when its config has changed: nvim only, on the same file and line. It waits until the change is a minute old and the editor has been left alone for five minutes in normal mode, with everything saved and one window open. Its head says `config changed` meanwhile. Cmd + r, r does it at once. This needs the `nvim` function in `.shellrc` and `nvim/lua/desk/surface.lua`.

**A shell** whose startup files have changed also says `config changed`, and is never restarted. `exec $SHELL -l` or a new terminal takes the change in.

## After a crash or a restart

**What comes back:** a session, resumed with its draft; an editor on its file, stopping at its swap-file question after a crash; a shell, in the directory it was last in. All return to their places. A session that never sent a message starts again under its own id. A cloud session's terminal is made from the setting, on its own.

**What is lost:** a turn in progress, a prompt or question waiting for an answer, what ran in a shell, and an edit not yet in the editor's swap file.

**When:**

- After a machine restart they come back by themselves, two at a time: the staged one first, then the one typed into, the pinned ones, and the rest by place. Resuming sends nothing, so it costs no tokens.
- After anything else (the holder died, `stop`, an exit with an error) they are only offered. So is one that was brought back less than five minutes before the machine went down.
- What was closed on purpose stays closed, and a session ended with `/exit` comes back as a shell. `node cli.mjs restore --ids <desk id>` brings a closed one back.
- A session running somewhere else is left alone, and its card says where.

Each card says where it is on the way back, and what is typed into it then is dropped. When all are done, one line says what came back, what did not and why, and what was lost. It stays until clicked away.

`node cli.mjs restore` does the same from a shell, for everything stopped. To do it by hand, `<dir>/restore.json` has each terminal's `cwd`, `seat`, `sessionId` and unsent text, and `lib/restore.mjs` describes the fields and the steps.

Two processes never run on one session: every way of starting one checks first. The exception is two starts within a few seconds, one in the desk and one outside it.

The window saves its places, stage, pins and position as they change, and opens on the screen it was on, or on the primary one when that is gone.

Not yet seen: the visible window coming back after a real machine restart.

## Tiles

Under the stage, the same in both views: a chart per thing counted, a line for the dashboard's health, one for the alerts and one for the Claude seats' usage, the last two sharing a line where the stage is wide. A window under 600 px high shows none of it.

The charts' height follows the window's; in one under 800 px high, on a narrow stage, or with more than four, they are low, with the figures beside the bars. What is cut there is whole on hover. Their height, and so the stage's, changes only when a warning comes or goes or is worded longer, when a source is set or removed, or when it gives a part or a number of charts it did not before. A reading that lacks a part keeps its room, unless the charts stand in two rows.

**Warnings** stand under the seats' line until what they say is put right, a row each, wrapped rather than cut: Hammerspoon not running ("Keys"), why the dashboard source could not be read, and the source's `note`. A window under 600 px high shows them alone, under the stage.

`dashboardSource` is one of:

- a file, absolute or relative to `<dir>`, or an http(s) URL;
- a command, `{"command": ["/abs/path/program", "arg"], "everyMinutes": 5}`. It is run without a shell while a window is open. Its output is kept in `<dir>/dashboard.json`. When it fails or takes over two minutes, the last answer stays, with why beside it.

The source is JSON, every field optional but `version`:

```json
{
  "version": 1,
  "at": "2026-12-15T09:00:00Z",
  "note": "what is wrong with the reading, in a few words",
  "health": {
    "title": "what it is the health of",
    "status": "ok | degraded | down",
    "summary": "one line",
    "url": "https://…",
    "parts": [
      { "name": "search", "status": "ok | degraded | down", "level": "its own word for it", "at": "2026-12-15T08:58:00Z" }
    ],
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
    "earlierLabel": "last week",
    "series": [
      { "name": "questions", "hours": [ { "hour": "2026-12-15T08:00:00Z", "count": 1234, "earlier": 1200 } ] }
    ]
  }
}
```

**Usage** takes up to six series, and shows the last 24 full hours of each, the latest hour's count and the sum. The hour still running is left out. A `count` of null means not known, and is drawn hatched. `earlier` is a count to compare with, such as the same hour a week before; `earlierLabel` says when that was. The sum's change shows only when every hour of both is known. For one series alone, `hours` can stand directly in `usage`. The latest hour's time is coloured when it ended over three hours ago.

**Health** takes up to eight parts. A reading over 15 minutes old, or without a status, has no colour. When the source could not be read again, or has a `note`, nothing in it shows as green.

**Alerts** shows the open count, the oldest one's age, and one not done, those that affect end users first. Hovering gives up to three, each with its `impact`. The count says "reading unknown" when it is missing, over 30 minutes old, or could not be read again.

**Alerts from Slack** replace the dashboard's own when `alerts` is set, `{"channels": ["<channel id>"]}`. The other keys are at the top of `claude/desk-alerts`, which the server runs every `alerts.everyMinutes` (10) while a window is open. Each run costs one or two model calls. Which posts count as alerts, and what their reactions mean, is in `claude/desk-lib/alerts-slack.jq`.

**The seats' line** reads `w1 3h:62% Tue 10h:71%`. The five-hour window has three hours and 62% left; the week resets on Tuesday at 10 and has 71% left. `!` marks one being used faster than it lasts. A seat not used in the last five hours shows only its week. The figures come from the files the statusline writes. `touch ~/.config/claude-model-limits` adds each model's own week, as `f:71%`.

## The topics

The default view. Over the stage, one line has every terminal with its place: a filled dot while it works (a short pause between turns does not count), a ring at its prompt, a dashed ring for a cloud session not known now, a red dash when stopped, "?" in amber while it asks. A click stages it. Right of the stage are the topics: the work under way, wherever its parts live (a session, GitHub, Jira, Slack, mail). A topic is for the owner if any part is, else moving, else waiting, else live.

- What is for the owner has a row each: its headline, the deadline, its advice on one line (whole on a big screen), and where it lives: its session's place, its link's site, or both.
- A row that blocks a session says "blocks" and its name at the end of its headline, in amber; one that blocks bigger work says "blocks work". The headline is cut to leave them room. An open row, or a row's tip, says it in words, also for what blocks only itself or nothing.
- From the top: what of it is due today or overdue, the soonest first; then the other numbered questions and what blocks a session; then the rest under their topics, the soonest deadline first. A row that stands above the topics is not in its topic too. Among rows due at the same time, and among the questions, the order is by `blocks` (session, work, item, nothing, none), then by number, a numbered row before the rest.
- A numbered question (a title starting "2-63. ") shows 63 for its mark, which is what the owner answers by.
- A click or Return on a row for the owner, or a click on its mark, opens it where it stands: title and advice whole, what comes of doing nothing, what it blocks, and its link on a line of its own. A message opens in its own view. Under an open topic, rows are whole already.
- The other topics are names in one column, each with a mark per part: a triangle for what moves, a diamond for what waits, a red dash for what stopped. A click on a name opens every part under it, live ones included.
- Among these, a row with no `topic` is no name of its own: they are all under "Other", the last, together with a topic of that name.
- A click on any other part opens its link, or stages its session when it has none. What does not fit scrolls, and the panel says how much lies below. One topic or row is open at a time, and a row of the open topic opens within it. A changed file does not move what is being read or close what is open, and the marked row stays put while the list has the typing. Without it, a list at its top stays there, so what comes in above is seen.
- Caps + s takes the typing into the list, to do all of this by keys ("Keys").

**What the terminals off the stage ask** stands over the list, the longest waiting first: two in full, the rest on a line each. "For you" counts them. While the pointer is over the topics, or a row is marked with the keys, nothing there moves: a change waits until the pointer or the typing leaves, or has been still for a while (half a minute for the pointer, ten seconds for the keys). Typing in a terminal ends the pointer's hold, until the pointer moves over the topics again. With a second stage or a card in the topics' place, two of them (one on a low stage) lie over the stage instead, at its top, or at its bottom while the cursor is near the top.

**Over the stage's first rows** stand the questions a key asks (Cmd + r, Cmd + u, Cmd + m) and the line about stopped or restored terminals. Nothing that lies over the stage resizes it. Notes that ask nothing stand at the end of the top line.

The rows come from a file that a session keeps, `overview` in `<dir>/settings.json` (absolute, or relative to `<dir>`). While the view is up, a change shows within a second. With no file, or one that is missing or cannot be read, the panel says so and the desk works as before.

```json
{
  "written": "2026-12-15T09:40:00+01:00",
  "rows": [
    { "state": "you", "title": "Renew the mooring before the list closes", "short": "Renew the mooring", "topic": "Winter berths", "product": "Harbour",
      "session": "harbour-main", "due": "2026-12-18T12:00", "advice": "Yes, for a year", "ifNothing": "the berth goes to the next boat", "blocks": "work" },
    { "state": "you", "title": "Answer Kari about the berths", "topic": "Winter berths", "from": "Slack", "link": "https://example.com/thread/1", "due": "2026-12-19" },
    { "state": "waiting", "title": "New sails", "product": "Boat", "waitsFor": "the sailmaker" },
    { "state": "moving", "title": "Paint the hull", "product": "Boat", "session": "boat-main" },
    { "state": "live", "title": "The tide table online", "product": "Harbour" }
  ]
}
```

- Only `state` (`you`, `waiting`, `moving`, `live`) and `title` are required, and every value is text. A `kind` of work is read and not shown.
- A `title` of a `you` row that starts with two numbers and a full stop, "2-63. ", makes it a numbered question; the desk shows only the second (the phone page has the title as written). The two together name it from one write of the file to the next, so a number is not given to another row while the first is there. A comment (c) has the title whole.
- Rows with the same `topic` are its parts. A row without one is a topic by its title, or a part of the topic that has that name. Names are compared without regard to case or extra spaces. `product` groups the topics on the phone page alone: a topic whose parts name several goes under the one its parts for the owner name, else the first.
- `short` and `blocks` are read on `you` rows. `short` is the headline in a few words, shown on the desk in place of the title until the row or its topic is opened; a comment (c) and the phone page have the title. `blocks` is what waits while the row does: `session` (a whole session stands still), `work` (a bigger piece of work waits, the session does other things), `item` (only the thing itself) or `nothing`. Any other value is as none.
- `from` says where a part lives. Without it, its link's host does, else its session.
- `written` is when the rows were true, by the clock.
- `due` is a day, which lasts to its end, or a time, local unless it names a zone.
- `session` is the session's name as its card shows it.
- `link` opens only when it is http or https.
- Write the whole file under another name beside it and move it into place, so it is never read half written.

The panel shows when the file was written, in amber after three hours. With no `written`, or one later than the file's own last change, it shows when the file changed and says so. When the file cannot be read, it says why over the last rows it could read. Rows and fields it cannot use are counted, and named on hover. A moving part whose session is not running is marked stopped.

For a phone, `node ~/dotfiles/desk-surface/overview-page.mjs [overview.json [page.html]]` writes the same topics as one HTML file, with no script and nothing loaded from outside, and prints its path. By default it reads the file above and writes `topics.html` beside it. It is a snapshot: it gives dates in place of "today", says nothing of which sessions run, and is never written inside this repo.

## Cloud sessions

A Claude Code session that runs in the cloud gets a terminal here like any other: its place after the rest, its name, its dot, the stage, the pin, scrolling and search. It only shows the session, and what is typed into it goes nowhere; to write to it, use the link at its foot. `cloudSessions` in `<dir>/settings.json` names them, read on each use:

```json
"cloudSessions": [{ "name": "harbour-sails", "id": "session_…", "configDir": "/Users/kari/.claude" }]
```

`id` is the end of the session's address on claude.ai, and `configDir` the config dir of the account that owns it. An entry that cannot be used gets no terminal, and the line about stopped terminals says why.

- **What it shows:** what was asked and what Claude said, oldest first with times, and each tool call on a quiet line; not what tools answered. A row too long for the read is marked cut. Older messages than what is kept are on claude.ai.
- **Its dot and words:** `working` and `idle` with the time the session last did something. A turn that has not ended but has been silent for 25 minutes reads `no news since`. A dashed ring means the desk does not know how it is now: `not read yet`, `could not be read`, or `not read since` a time with what it was then, after a failed read or one more than ten minutes old. It says `not known now` where two reads in a row after a turn's end found only things that are not shown, as when subagents do all of the latest work. A failed read is said at the foot, and what was read before stays.
- **Reads:** only while a window is open and in front, one at a time, each session every three minutes, and every half minute while its terminal is large (the stage, the second stage or an open card). A session whose terminal is closed is not read. After a failure the wait grows, up to ten minutes. A read is one headless `claude` run of a few seconds with a mod (`cloud-mod/`) that lists the events since the last read. It costs nothing: the run names a model that does not exist, so no model call can succeed even if the mod fails to load (`lib/cloud-read.mjs`).
- **What is kept:** up to 300 events a session, in `<dir>/cloud/view-<session id>.json`, readable by the owner's user alone. The log has how long each read took and how it went, and no words of the session.
- **Closing and bringing back:** Cmd + w, Cmd + w closes its terminal as any other, and it stays closed. What was read stays; `node cli.mjs restore --ids cloud-<session id>` brings it back, to be read at once if due, as does taking the entry out of the setting and putting it in again. Taking it out removes the terminal and what was kept.

## Messages

A session puts the Slack and Gmail messages it writes for the owner in the desk (`cli.mjs message --help`). Each is a row for the owner under its topic, marked "ready to send" or with what holds it, and "changed since you read it" once a session has changed it. In the cards view, the stage's head says how many can be sent. A message opens in the topics' or the cards' place, drawn as Slack or Gmail will show it, with what it answers above. None of its text is left out of the drawing; what the window can't draw as they would stays as typed. "Draft" here means only the kind Slack and Gmail keep.

**Changing one.** The owner edits it in nvim, with their own config and without their save hooks. The text is saved as it is typed, so closing the window, a crash or a server restart loses none of it. What is typed or pasted while nvim starts is held and goes in, in order, once it takes typing, and what follows a paste once the paste is in. If that takes more than five seconds, or never comes, the message says so. For a mail, To, Cc and Subject are the lines on top. Moving the typing elsewhere ends the edit and keeps it. That nvim holds the message and nothing else: a key or command that opens another file fails there. Any session can change a message too, from its current version and not while it is being edited; its new words are green. Every version is kept until the message is deleted. An edit that can't be taken in stays saved and is tried again, and until then the message is neither shown nor placed.

**Placing one** makes it a draft in Slack or Gmail. The desk's server starts one headless `claude` run with a mod (`draft-mod/`) that hands the text to the connector's draft tool, with no model turn: about five seconds. The run can call only the two draft tools, with exactly the text that was shown (`lib/placing.mjs`). A press within a second after something else than the owner changed the text is refused, since it was meant for the text before. The server takes the request from a window only. That stops mistakes; it does not stop a program of the same user that sets out to pose as a window.

The run is on the account of the session that wrote the message. If that account can't place it, another that has the connector does, and the message says which.

It counts as placed only when the answer shows the draft, and as not placed only when the answer is a refusal known to come before a draft is made. Anything else, and no answer within the time limit, means it may be there or not: the message says to look, and nothing is tried again by itself.

One that is placed or discarded keeps a dim row under its topic, with a link to the draft or an undo, until it is taken off the list or a day has passed. Slack holds one draft per channel, and one placed there can only be changed there.

**The desk does not send.** To send a message, tell a session; it marks it as sent.

**The signature** on a mail is an HTML file named by `signature` in `<dir>/settings.json`. It is shown under the text and goes along when the mail is placed; with no setting a mail has none. Simple formatting, tables, links and pictures are kept; the window shows it without its colours. Gmail's draft tool takes out every picture that isn't attached, so for a picture on the web, put a copy with the same file name beside the signature: PNG, JPEG, GIF or WebP, at most 2 MB, and 4.5 MB for all of them. It is attached and shown in its place. Without a copy the mail goes without the picture, and the window says so.

The messages are files in `<dir>/messages`, readable by the owner's user alone. One marked as sent loses its text at once; one placed, withdrawn or discarded is deleted after a day. A file there that isn't a whole message is passed over, and the topics say how many. The log never holds text, names or addresses.

## For agents

All with `node ~/dotfiles/desk-surface/cli.mjs`, against the running desk:

- **Start a session:** `open --cwd <dir> --seat <config dir> --name <name> --prompt <first message>`. It prints the desk id as `id`, and as `dir` the desk it opened in, which the folder decides when there are two. A restore does not send the prompt again.
- **Close a terminal:** `kill --id <desk id>`, which ends what runs there.
- **Move a session in or out:** "Moving a session in or out" above.
- **Move one to another seat, in its place:** `claude/move-session-seat.sh --end <session id|name> <seat>`.
- **Give the owner a Slack or Gmail message to read, change and place:** `message put --file <file>`, and `message --help` first. To change one, `message read`, then `message write` from the version it gave. `message topics` lists the topics to put one under.
- **Is it here:** `where --session <session id>` prints the desk id, `running` or `stopped`, and the state dir, which goes with the id as `--dir` when there are two desks. `show --session <session id>` stages it and brings the window forward.
- **Restart one:** `restart --session <session id>`. `claude/restart-session.sh` does this by itself for a session the desk hosts.

## Logs

`<dir>/events.log` has one JSON line per event from the server, the holder, the window and the hooks, and `node cli.mjs log` prints the end of it. It records starts, exits and why, restores, updates, keys the window acted on, typing that was dropped, scrolling, and errors. It never holds what was typed or what a prompt box held: a reply is logged by its length, a link by its host. Past 4 MB it moves to `events.log.1`.

An open card that shows nothing of its terminal is logged as `card-blank`, with why. `--log-keys <file>` on the window writes every key chord to a file, for testing.

## Screen reading

Answering a session from a shell (`cli.mjs reply`, `answer`, `pick`) and putting a draft back both read Claude Code's screen, and depend on two things in the owner's setup: `CLAUDE_CODE_NO_FLICKER=1`, which the `claude` function sets, and a status line that starts with the vim mode, `[I]` or `[N]`. Without them both are refused, and the reason names what is missing. What a session is doing comes from its hooks and does not need them.

## Decisions

Choices that could look arbitrary, with their reasons. The details are in the files named.

**The window**

- The stage has the same size in both views, so Cmd + o redraws no session on it. The two share their rows, and the tiles under them (`app/style.css`).
- Only a terminal that is shown is resized: one on the stage or in an open card. The rest take their size when they come into sight (`lib/stage.mjs`, `ptySizes`).
- The topics view has no card to open, so a key that would open one stages the terminal instead, and typing never goes to a terminal that is not on the screen.
- Cards stay in place order, and opening one moves none. A terminal is where its number says, whatever runs in it.
- A card opens only because the owner opened it or is in it. Opening those that run would fill the column with cards nobody is reading.
- Caps + Return and Opt + N never close the card being typed into, since that would move the typing elsewhere.
- An open card is the terminal itself, moved between the stage and the card, and is given the card's size. A drawing of it would need every click, selection and scroll built again, and an editor drawn at the stage's size wraps wrongly in a card (`app/renderer.js`, `placeTerms`; `lib/stage.mjs`).
- The second stage is a card with the whole column, so every key for a card works on it and nothing is laid out twice (`lib/desk.mjs`, `taking`).
- Character widths follow Claude Code's count, through `@xterm/addon-unicode-graphemes` on both the page and the server. With xterm.js's own, an emoji such as ⚠️ pushes the text after it into the wrong cells (`test/widths.test.mjs`).
- A bell never brings the window forward or takes focus. A mark made with Caps + b stays when the terminal is seen, because it is a reminder and seeing it does not settle it.
- Electron's bundle keeps its name. Named for the desk, Spotlight would offer a bare Electron beside the launcher (`lib/bundle.mjs`).

**Keys**

- The window's own keys are mostly Cmd chords, because no program in a terminal sees Cmd.
- Caps chords reach the window over a socket. Typed at it, a chord the window did not take would end up in the terminal, and Caps + h/t/n/s must still move the window focus when the window does not answer (`app/main.mjs`, `capsKey`).
- The topics' list takes its keys in the window's process, before the page, so no key pressed there can reach a terminal while the page is busy. One pressed right after Return, g, c, h, l or an Esc that closes waits for what that came to (`app/main.mjs`, `listKey`). What tells typing from its keys is in `lib/list.mjs`.
- c types `o` and Delete before it goes to the draft's end: that puts Claude Code's prompt in insert mode from either of its vim modes, and the mode its status line shows lags behind (`lib/claude.mjs`, `commentKeys`).
- r is pressed by habit, so it never costs work: a restart that loses something takes Cmd + r again.
- Shift + Return and Esc are sent to Claude Code as Ghostty sends them. Plain Return would submit, and a plain Esc with a key right after it reads as Alt (`lib/input.mjs`).

**Starting and restarting**

- The holder is never restarted with the rest, since every session goes with it. A change to `holder.mjs`, `lib/wire.mjs` or `lib/log.mjs` costs every session a restart, so keep them small and change them rarely.
- After a crash, terminals are offered and not brought back. A crash that restores itself can loop.
- Quitting an editor or Claude Code leaves the shell. An editor that started again by itself would undo a quit.
- An editor restarts on its own and a shell does not. A saved editor has everything on disk, while a shell's jobs and variables would be lost.
- A restart names what it would lose and lets the owner decide. It refuses only what could not be resumed.
- Hooks come in as a plugin. A second `--settings` would replace the one the `claude` function passes (`lib/claude.mjs`).
- A session is recognised by its hooks and by Claude Code's own record of running processes, since a command line does not show what `/resume` or `/clear` changed.
- Terminals start from a clean login environment. `restore` may be run from inside a session on another seat, and that must not leak (`lib/launch.mjs`).
- The server, the holder and the hooks run under node. Under Electron a hook never exits, and each one waits out its timeout (`lib/node.mjs`).

**Tiles**

- An unmarked alert is amber, never red, and does not affect the health. A missing reaction says only that nobody recorded a close.
- More or less usage than before has no colour, since neither is good or bad in itself.

## Later

- Images and HTML that a session makes, shown in the window. HTML in a browser beside it is usually better.
