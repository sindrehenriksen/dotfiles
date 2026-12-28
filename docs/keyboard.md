# Keyboard model

How modifiers, layers and app shortcuts are arranged, on both machines. Window placement lives in [window-layout.md](window-layout.md); this file covers everything that is about keys rather than frames.

The two implementations are meant to stay in step — see "Parity" below.

## The shape of it

macOS gives you two separate command modifiers: Cmd for app commands (copy, new tab, save) and Ctrl for terminal control codes. Linux collapses both onto Ctrl, which is why terminals need `Ctrl+Shift+C` to copy — the plain chord is already taken by SIGINT.

The Linux setup buys the missing modifier back by making **Super the app-command key**, so `Super+C`/`Super+V`/`Super+T` mean the same thing in a terminal and a browser, and Ctrl is left alone for control codes. That is the single idea the rest of the Linux config serves.

## Modifier positions

Goal on both machines: the app-command modifier sits next to the space bar on both sides, as Cmd does on an Apple keyboard.

| | macOS | Linux |
|---|---|---|
| Caps | → F18, then tap/hold in software | → tap/hold layer |
| Left of space | Alt ↔ Cmd swapped (external kbd) | Alt ↔ Super to be swapped |
| Right of space | Alt ↔ Cmd swapped (external kbd) | AltGr, left alone |
| Bottom-left corner | fn ↔ Ctrl on the built-in keyboard | already Ctrl, nothing to do |

AltGr is load-bearing — it types the Norwegian letters on Programmer Dvorak — so it has to land somewhere. On the Mac's external keyboard it moves to the Menu key. The laptop has no Menu key to move it to. The key in that position is printed with a small menu glyph and is not one: it is a **Copilot key**, and one press emits `KEY_LEFTMETA` + `KEY_LEFTSHIFT` + `KEY_F23` together. The legend is worth distrusting on sight — it is what sent this diagnosis the wrong way for an afternoon. Nothing can be mapped onto it, because its Meta and Shift are the same events the real keys send. So the right-hand side is left alone there, AltGr keeps its position, and Super lives only to the left of the space bar.

## Caps as a layer

Tap for Escape, hold as a modifier. Held:

- `h` / `t` / `n` / `s` — move focus west / north / south / east, across screens. In the desk surface's window, between its terminals first, and out of it at its edges (`desk-surface/README.md`, Keys).
- one letter per app — jump to it, launching if needed.
- `Return`, in the desk surface only — its pin; Return anywhere else.
- `b`, in the desk surface only — its 🔔 on the terminal typed into; `b` anywhere else (macOS).
- `p`, from any app — the desk surface's notes review of staged suggestions, the desk brought forward (macOS; `desk-surface/README.md`, Keys).
- `Shift` + `h` / `t` / `n` / `s`, in the desk surface only — its split left / right and the card's height less / more; anywhere else, the same as without Shift.

The program behind the layer comes back after a crash: a launch agent starts Hammerspoon again (`macos/README.md`, "Caps Lock needs Hammerspoon"), and systemd restarts xremap.

The tap/hold split has to disambiguate a chord (letter released first) from a roll (Caps released first), since every letter bound here is also a vim command. macOS does this in `hammerspoon/init.lua` with an event tap and a buffer that replays keys once the decision lands.

### App jump keys

| Key | macOS | Linux |
|---|---|---|
| `c` | Chrome | Chrome |
| `g` | Ghostty | Ghostty |
| `z` | Safari | Brave |
| `f` | Finder | *unmapped* |
| `b` | *the desk's 🔔, above* | Files (nautilus) |
| `w` | Claude | Claude |
| `r` | Notes | *unmapped — see below* |
| `l` | Slack | *pending — not installed* |

On Linux `b` is exempted inside Ghostty, where it types Escape-then-b instead of jumping to Files. `Esc`→`b` is back-a-word in vim and readline, typed as one fast roll, and a layer that engages on hold time cannot tell that roll from a deliberate hold — so the motion gets the key and the app jump is given up in terminals only. Nothing else on the layer is exempted; `w` stays Claude.

`r` stays unmapped on Linux rather than pointed at a replacement. Apple Notes has no Linux client, and iCloud web paints the note body into a canvas, so selection and copy are pixels the browser cannot reach. What keeps it in use regardless is iPhone Spotlight: pull down from the home screen, type a note's name, and it is there without opening an app. No third-party notes app does that — Core Spotlight is open to them, but Obsidian, Joplin and Notesnook have never shipped it, and the end-to-end encrypted ones structurally cannot. The trade has been weighed once already; don't re-suggest a replacement without a new argument.

### The break reminder's keys

After 30 minutes of use a small overlay asks for a 20-second break (`hammerspoon/break-timer.lua`, macOS). It counts down while keyboard and mouse are left alone, so there is no key to start it. While it shows, and only then:

- `d`: delay it 2 minutes, as often as wanted.
- `m`: skip it; the next one comes in 30 minutes.

Both are free on the layer the rest of the time and sit under the right index finger while the left hand holds Caps. Clicking either one on the overlay does the same.

### Copying out of iCloud Notes

Its keyboard copy cannot be made to work on this layout, and no chord fixes it. Copy is the browser's native one, which Chrome matches on the letter, so it wants the key that types `c`. iCloud's own shortcuts match on physical position instead, and on Dvorak that key sits physically where `I` is, so iCloud reads it as italic and swallows the event first. Going the other way, the physical `C` key types `j`, which Chrome takes as its downloads shortcut. Both routes are blocked, by different layers.

Passing Super through untranslated does not help: `metaKey` reaches the page perfectly well and iCloud does not act on it, so there is no Cmd-bound handler to reach. Rules that existed for that theory have been removed.

Select the text and press `Super+Shift+V` in Ghostty instead. The selection is real DOM text and lands in the selection clipboard like any other, so the copy command is the only broken part and pasting the selection never uses it. That binding is Linux-only in effect: macOS has no selection clipboard, which is why none of this arises there.

## Modifier taps

Tapping a modifier on its own sends a chord that otherwise needs two hands. Holding it, or using it with anything else, behaves normally.

- Left Ctrl → `Ctrl+Tab` (next tab)
- Left Shift → `Ctrl+Shift+Tab` (previous tab)

Two guards keep stray taps from firing, since both keys are ones the hand brushes constantly:

- **Quiet before** (300 ms): a real tap starts from rest, a stray one lands mid-burst. Tab is excluded from that clock, so the gesture cannot block itself and repeat taps still walk back several tabs.
- **Quiet after** (80 ms, Shift only): a Shift released a fraction early, just before the letter it was meant to capitalise, is indistinguishable from a deliberate tap until that letter lands.

`Shift+Tab` deliberately stays free — it is reverse focus traversal in GUI apps and the mode switch in Claude Code.

On Linux this currently costs `Ctrl+click` and `Shift+click`. A dual-function modifier in xremap does not carry its modifier into pointer events at any hold threshold, so a modified click arrives bare and links stop opening in new tabs. Key events are unaffected, which is why every shortcut keeps working and the breakage stays hidden. Position-swapped modifiers are fine; it is specifically the held/alone form.

The taps are kept anyway, deliberately. Having both needs a remapper whose tap-hold does not share the flaw.

## Super as the app-command modifier (Linux)

Translate per application rather than remapping the key globally. A blanket Super→Ctrl remap would put `Super+C` back on SIGINT in a terminal, rebuilding the exact problem this is meant to solve.

- Apps with real keybinding config (Ghostty, editors) and the desk surface bind `super+…` natively. No translation, no window-detection race.
- Apps that cannot be told (Chrome, GTK apps) get their chords rewritten by app-conditional rules: `Super+V` → `Ctrl+Shift+V` in a terminal, → `Ctrl+V` elsewhere.
- Translate a **named list of keys**, never the modifier itself, or `Super+Tab`, `Super+Space` and every window-manager binding break.

### Text navigation

Emitted as sequences, which works in far more places than the nearest single chord would:

| Chord | Sends | Why not the obvious thing |
|---|---|---|
| `Super+←` / `→` | `Home` / `End` | |
| `Super+↑` / `↓` | `Ctrl+Home` / `Ctrl+End` | |
| `Super+Backspace` | `Shift+Home`, `Backspace` | `Ctrl+U` only works in readline, not GTK fields |

### GNOME shortcuts that have to move

`Super` is heavily spoken for out of the box:

| Binding | Default | Disposition |
|---|---|---|
| `toggle-message-tray` | `<Super>v`, `<Super>m` | must move — `Super+V` is paste |
| `focus-active-notification` | `<Super>n` | must move — `Super+N` is new window |
| `rotate-video-lock-static` | `<Super>o` | must move — `Super+O` is the desk surface's other view |
| `toggle-quick-settings` | `<Super>s` | must move — `Super+S` finishes a message edited in the desk surface |
| `toggle-application-view` | `<Super>a` | clear it: `Super+A` is select all, and the overview on `Super+Space` leads to the app grid |
| `overlay-key` | `Super_L` | clear it; a modifier held all day should not open anything on its own, and the overview moves to `Super+Space` |
| `switch-applications` | `<Super>Tab` | keep — already matches Cmd+Tab |
| `panel-main-menu` | `<Super>space` | clear it — the binding does nothing at all in Shell 46 |
| `toggle-overview` | unbound | bind to `<Super>space` — this is the Spotlight equivalent |
| `switch-input-source` | `<Alt>Shift_L` | move it — the Copilot key emits Alt+Shift and fires it on every press |
| `minimize` | `<Super>h` | keep — matches Cmd+H |
| `show-desktop` | `<Super>d` | free it — bookmarking is the more useful chord |

## Layouts, and a trap worth knowing

The layout is Programmer Dvorak (`us+dvp`) with Norwegian as a second source. Two different naming worlds meet here:

- **GNOME shortcuts** (`gsettings`) are matched by **keysym** — write the letter you actually type.
- **keyd / xremap** work on **evdev keycodes**, which are physical positions named after the US-QWERTY letter that sits there. The key that types `n` on Dvorak is called `l` in an xremap config.

So every binding in `hammerspoon/init.lua`, which is written in Dvorak letters, needs translating when it is ported. Letter positions are the same in Programmer Dvorak as in plain Dvorak; only symbols and the number row differ.

| Types (Dvorak) | Config name (QWERTY position) |
|---|---|
| `h` `t` `n` `s` | `j` `k` `l` `;` |
| `g` `c` `r` `l` | `u` `i` `o` `p` |
| `m` `w` `v` | `m` `,` `.` |
| `b` `z` | `n` `/` |
| `,` `.` `o` `e` | `w` `e` `s` `d` |

## Claude Code's vim mode

Its vim keys cannot be remapped (`claude/keybindings.json` reaches only Claude Code's own actions), and two of them do not do what vim would:

- **There is no redo.** `u` undoes and nothing redoes. `Ctrl+R` was the global history search, which is a trap in normal mode, so it is unbound; history search is still on `/`.
- **`/` in normal mode opens history search**, not the slash-command menu, so typing a command while you think you are inserting lands there. `i` then `/` gets the menu. No setting changes it.

## Parity

A change on one machine should be mirrored on the other, unless there is a reason not to and that reason is written down here. Divergences that are deliberate today:

- **fn ↔ Ctrl** is macOS-only. The laptop already has Ctrl in the corner.
- **`z` is Safari on macOS, Brave on Linux.** Brave is not used on the Mac.
- **`Super+D` is freed on Linux** so `Cmd+D` bookmarking works. Nothing to mirror: show-desktop on macOS is F11 and Mission Control, not Cmd+D.
- **Caps hold** is a software layer on macOS (Hammerspoon) and lives in the input remapper on Linux, but the bindings match.
- **The modifier taps cost `Ctrl+click` and `Shift+click` on Linux**, and are kept regardless. See the section above.
- **Desk (the notes review and its scheduled passes, `docs/desk.md`) opens tabs on macOS and windows on Linux.** On macOS tabs open in Ghostty through Hammerspoon and passes run from launchd; on Linux every tab is a new Ghostty window and passes run from systemd user timers, with the limits `docs/desk.md` lists.
- **Restarting a session in its tab is Cmd+Opt+R on macOS and Super+Alt+R on Linux, by different means.** Pressed in a Ghostty tab running a Claude Code session, either shows what a restart would do, the subagents it would end, and that unsent text in the input box is lost; a second press within ten seconds of that showing restarts the session in its tab, subagents or not. A restart that cannot work is refused on the first press, with why. On macOS the chord is Hammerspoon's, bound only while Ghostty is the active app, so other apps keep it. On Linux nothing outside Ghostty can type into a tab, so Ghostty does the typing: `ghostty/linux-keybinds` (included by `ghostty/config`, linked only there, so macOS never sees it and Ghostty cannot shadow Hammerspoon's chord) clears Claude Code's input line and enters `!restart-self.sh` as a bash-mode command, which runs in the session's own shell. It works only for a session started through the `claude` shell function after this was set up; any other is told to exit and resume once by hand. The stale-session notification offer (`docs/desk.md`, "Stale sessions") stays macOS-only.
- **The review overview's full-height window is macOS-only.** nvim names its terminal to Hammerspoon (`hammerspoon/desk-window.sh`), which finds the window through Ghostty's AppleScript; nothing bridges it to the GNOME extension, so on Linux the window stays as it is.
- **The layout picker's browser and desk surface pair is Linux-only** (`docs/window-layout.md`). Its sizes were chosen for the ultrawide on the laptop and have not been tried on the Mac, so the Hammerspoon picker does not have it.
- **Super is on both sides of the space bar on macOS, only the left on Linux.** The right-hand key there has to stay AltGr for the Norwegian letters, and the key that would otherwise take AltGr is a Copilot key that cannot be remapped at all.
- **`caps`+`b` is exempted inside Ghostty on Linux**, for the reason under the app jump keys above. macOS needs no exemption, since release order tells the roll from the hold.
- **The Caps layer's desk surface keys are macOS-only.** Hammerspoon asks the desk's window over a unix socket before it moves the window focus; xremap has no way to ask, so on Linux Caps + `h/t/n/s` moves the window focus in the desk as anywhere. Caps + `b` is Escape-then-b there, as in Ghostty.
- **The break reminder and its Caps keys are macOS-only.** It is a Hammerspoon overlay reading Hammerspoon's idle time and microphone state; nothing on Linux draws one yet.
- **The Caps layer engages by hold time on Linux, by release order on macOS.** Hammerspoon waits to see which key comes up first and replays what it buffered, so a `caps`→`b` roll yields Escape then b with no delay. xremap cannot reorder, so it needs a hold threshold instead, and the layer costs a real wait before it engages.

## Status

macOS is built (`hammerspoon/init.lua`, `macos/keyboard-remap.sh`).

Linux is built too, in `linux/` — the keyboard layer on xremap and the window layer as a GNOME Shell extension. See its README for how the pieces fit, what still needs confirming on first run, and the gaps that remain. Everything on this page below "Caps as a layer" is implemented there.

The earlier attempt left two things that `linux/setup-input.sh` and `gnome-shortcuts.sh` clear out: `keyd`, installed and running against a 0-byte config, and Ubuntu's Tiling Assistant. The `xremap@k0kubun.com` entry in `enabled-extensions` was never backed by an installed extension at all.
