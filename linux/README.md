# Linux keyboard setup

The Linux half of the model in [../docs/keyboard.md](../docs/keyboard.md) — read that first; it says what the bindings are and why Super carries app commands. This file is only how the pieces fit together on this machine.

## What is here

| file | what it is |
|---|---|
| `xremap.yml` | the remapping itself, symlinked to `~/.config/xremap/config.yml` |
| `xremap.service` | user service, symlinked into `~/.config/systemd/user/` |
| `focus-or-launch` | app-jump helper for the Caps layer, symlinked into `~/.local/bin` |
| `gnome-extension/` | the window placement grid; the model is in [../docs/window-layout.md](../docs/window-layout.md) |
| `desk-surface`, `.desktop`, `.svg` | the desk surface's launcher and its icon, symlinked into place by `install_symlinks.sh`; a second desk's entry and icon are written on the machine ([its README](../desk-surface/README.md), "A second desk") |
| `setup-desk-surface.sh`, `desk-surface.apparmor` | lets the desk surface's window start under Ubuntu's AppArmor; needs root |
| `install.sh` | fetches xremap and its GNOME extension; no root |
| `setup-input.sh` | input-device permissions, and removes keyd; needs root |
| `gnome-shortcuts.sh` | GNOME settings: touchpad, idle suspend on battery, input sources, and clearing the defaults that collide with Super |

## First run

```sh
linux/install.sh
sudo linux/setup-input.sh
linux/gnome-shortcuts.sh
# log out and back in
systemctl --user enable --now xremap
systemctl --user enable --now systemd-tmpfiles-setup.service systemd-tmpfiles-clean.timer
```

The tmpfiles units create Claude Code's on-disk temp dir and clear it weekly, and keep two large caches out of the in-memory `/tmp` (`claude-tmp.conf`); Ubuntu ships them disabled for user sessions.

The log-out is not optional. Group membership only applies to a new session, and GNOME Shell cannot see a newly installed extension until it restarts — which on Wayland means logging out.

## Why xremap rather than keyd

keyd is the better tool for pure key-position remapping and it works at the console, but it has no idea which window has focus. Making Super behave like Cmd needs exactly that: `Super+V` has to become `Ctrl+Shift+V` in a terminal and `Ctrl+V` everywhere else. Only xremap can ask, via its GNOME Shell extension.

A second remapper alongside it buys nothing while the difference is only key positions, which both tools do. It stops being true if the tap-hold behaviour under Known gaps is ever wanted — kanata has primitives xremap lacks, and that is a real gain rather than a duplicated one.

## Verifying

One value in `xremap.yml` was written from documentation and has since been confirmed on this machine. It is worth re-checking on different hardware, since it fails quietly:

- **Ghostty's window class is `com.mitchellh.ghostty`.** If this were wrong the terminal would fall into the general Super translation, and `Super+C` would interrupt rather than copy:

```sh
busctl --user call org.gnome.Shell /com/k0kubun/Xremap com.k0kubun.Xremap WMClasses
```

## Known gaps

- **Directional swap is missing.** On the Mac, `Cmd+Ctrl+h/t/n/s` exchanges the focused window's frame with its neighbour. The extension does the focus half but not the swap; it would be the same neighbour-finding with an exchange instead of an activate. Left undone deliberately — it sees little use.
- **The two-window sizes live in the extension's JavaScript**, so changing one costs a logout: GNOME re-reads extension code only when the Shell restarts, and disable/enable reuses the cached module. Moving those numbers into the extension's GSettings schema would make a tweak a `gsettings` command taking effect immediately. Worth doing if they ever need more than occasional adjustment.
- **`Ctrl+click` and `Shift+click` arrive without their modifier**, so links do not open in new tabs. The tap-to-switch-tabs gesture causes it: a dual-function modifier in xremap does not carry into pointer events at any hold threshold. The gesture is worth more here, so this is accepted rather than fixed. Whether kanata's tap-hold shares the flaw is untested — it emits through a virtual device too, so do not assume it is immune, but the fault is in xremap's held/alone rather than in remapping as such, since position-swapped modifiers carry fine.
- **The Caps layer waits, and no threshold satisfies both ends.** It engages on hold time (`hold_threshold_millis`) rather than on which key is released first, so the layer costs a real pause that macOS does not. The two ends have been measured against each other and they overlap: at 100 ms a `caps`→`b` roll still reaches the layer, so Files launches instead of Escape-then-b reaching the shell or vim, and at 150 ms the layer itself feels slow to engage. It sits at 90 ms, which admits the misfire knowingly in exchange for the feel. Raising it is not the fix — the decision has to stop being a timing one, which xremap cannot do. The one case that cost something daily is carved out instead: inside Ghostty, `caps`+`b` types Escape-then-b and the Files jump is given up there. That works because the roll is a terminal motion; it does not generalise to the rest of the layer.

  Both of the above are fixable, but only by adding [kanata](https://github.com/jtroo/kanata) alongside xremap: it has `tap-hold-order`, which decides by which key comes up first rather than by how long the layer key was held, and `(require-prior-idle <ms>)`, which suppresses a tap that follows recent typing. Neither exists in xremap. kanata cannot replace it, having no window awareness for the per-application Super translation, so this means two remappers chained — kanata grabbing the keyboard and emitting a virtual device, xremap reading only that. Not done, because it doubles the input stack for a question of feel — worth revisiting if the pause or the stray taps still irritate after a few weeks of use rather than a few hours.
- **Slack and Notes are unmapped** on the Caps layer. Slack is not installed; Notes is a decision recorded in the keyboard doc.
- **Super is only on the left of the space bar**, unlike the Mac. The key right of it carries a small menu glyph but is a Copilot key: one press emits `KEY_LEFTMETA` + `KEY_LEFTSHIFT` + `KEY_F23` together, so nothing can be mapped onto it — its Meta and Shift are the same events the real keys produce. Read the scancodes rather than the legend. AltGr therefore stays where it is, on the right of the space bar.

  That chord is also why input sources are bound to `Super+Shift+Space` rather than GNOME's default `Alt+Shift`: after the modifier swap the Copilot key emits Alt+Shift, so it was switching layout on every press.

- **Vendor keys built on Left Meta are the recurring trap.** Two of them ship on this keyboard: the Copilot key sends `Meta+Shift+F23`, and the one marked PrtSc sends `Meta+Shift+S`, Windows' snipping chord. Both are indistinguishable from real modifier presses, so the `KEY_LEFTMETA` swap rewrites their Meta into Alt and whatever they used to trigger stops matching. The fix is to bind the post-swap form — `show-screenshot-ui` carries `<Alt><Shift>o` for exactly this. Expect any other vendor hotkey to fail the same way, and read its scancodes before believing its label.

  To see what a key really sends, stop the service and read the device — `RUST_LOG=debug` works too but writes every keystroke to the journal:

```sh
systemctl --user stop xremap   # it holds an exclusive grab
sudo evtest /dev/input/event2  # or read it directly; the input group suffices
systemctl --user start xremap
```
