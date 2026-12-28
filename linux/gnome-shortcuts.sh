#!/usr/bin/env bash
# GNOME settings: touchpad, idle suspend on battery, input sources, and the
# defaults that collide with Super as the app-command modifier.
# Idempotent; safe to re-run. See ../docs/keyboard.md for what stays and why.
set -euo pipefail

# Two-finger tap/click is right-click.
gsettings set org.gnome.desktop.peripherals.touchpad click-method 'fingers'

# Idle on battery for an hour: suspend, which then hibernates before a drain.
gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-battery-type 'suspend'
gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-battery-timeout 3600

# Lock screen on Super+Q, which frees Super+L for the dash-to-dock overlay
# numbers (needs that extension).
gsettings set org.gnome.settings-daemon.plugins.media-keys screensaver "['<Super>q']"
gsettings set org.gnome.shell.extensions.dash-to-dock shortcut "['<Super>l']"
gsettings set org.gnome.shell.extensions.dash-to-dock shortcut-text "'<Super>l'"

# Programmer Dvorak plus the physical keyboard's layout ('no' here).
gsettings set org.gnome.desktop.input-sources sources "[('xkb', 'us+dvp'), ('xkb', 'no')]"

# Not settable here: middle-click paste is turned off by hand, with
# `gtk-enable-primary-paste = false` under [Settings] in both
# ~/.config/gtk-3.0/settings.ini and ~/.config/gtk-4.0/settings.ini.
# The power button is logind's, not GNOME's: ../system/logind.conf.override.

# Super+V is paste and Super+N is new-window, so the notification bindings move
# out of the way. Super+M goes with the tray since it is the same action.
gsettings set org.gnome.shell.keybindings toggle-message-tray "[]"
gsettings set org.gnome.shell.keybindings focus-active-notification "[]"

# Super+O and Super+S are the desk surface's: its other view, and finishing an
# edited message. The rotation lock is of no use on this laptop.
gsettings set org.gnome.settings-daemon.plugins.media-keys rotate-video-lock-static "['XF86RotationLockToggle']"
gsettings set org.gnome.shell.keybindings toggle-quick-settings "[]"

# Super+A is select all, in the desk surface too, where xremap leaves Super
# alone. The app grid is still a click away in the overview, on Super+Space.
gsettings set org.gnome.shell.keybindings toggle-application-view "[]"

# Super+D becomes bookmark. macOS never bound show-desktop there either.
gsettings set org.gnome.desktop.wm.keybindings show-desktop "[]"

# Input sources move off Alt+Shift. The key right of the space bar is a Copilot
# key, not the Menu key it looks like: it emits Meta+Shift+F23 in one press, and
# the modifier swap below turns that Meta into Alt — so the key was switching
# layout every time it was touched. Nothing can be mapped onto it either, since
# its Meta and Shift are indistinguishable from the real ones.
gsettings set org.gnome.desktop.wm.keybindings switch-input-source "['<Super><Shift>space']"
gsettings set org.gnome.desktop.wm.keybindings switch-input-source-backward "[]"

# The key marked PrtSc is a vendor chord too: it sends Meta+Shift+S, Windows'
# snipping shortcut. It used to reach GNOME by coincidence — the alternate
# screenshot binding is Super+Shift+O, and on Dvorak the key that types `o` is
# the physical S. The modifier swap turns its Meta into Alt, so bind that form
# as well rather than losing the key.
gsettings set org.gnome.shell.keybindings show-screenshot-ui \
    "['Print', '<Super><Shift>o', '<Alt><Shift>o']"

# The overview moves off a bare Super tap and onto Super+Space, which is the
# Mac arrangement: tapping Cmd does nothing, Cmd+Space searches. A modifier
# held dozens of times an hour should not open anything on its own. GNOME
# ships panel-main-menu on that chord, which does nothing at all in Shell 46,
# and leaves toggle-overview unbound.
gsettings set org.gnome.mutter overlay-key ""
gsettings set org.gnome.desktop.wm.keybindings panel-main-menu "[]"
gsettings set org.gnome.shell.keybindings toggle-overview "['<Super>space']"

# xremap owns Caps now: tap for Escape, hold for the layer. The xkb swap would
# fight it. lv3:ralt_switch stays — the Menu key becomes the right Alt that
# feeds it.
gsettings set org.gnome.desktop.input-sources xkb-options "['lv3:ralt_switch']"

# Tiling Assistant is Ubuntu's snapping, unused and in the way of the grid.
current=$(gsettings get org.gnome.shell enabled-extensions)
for ext in tiling-assistant@ubuntu.com; do
    current=$(python3 - "$current" "$ext" <<'PY'
import ast, sys
lst = ast.literal_eval(sys.argv[1])
print([e for e in lst if e != sys.argv[2]])
PY
)
done
gsettings set org.gnome.shell enabled-extensions "$current"

echo "GNOME shortcuts applied. Kept: Super+Tab, Super+Space, Super+H."
