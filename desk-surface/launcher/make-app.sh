#!/usr/bin/env bash
# Builds "Desk Surface.app", so the window opens like any other app: Cmd +
# Space, its name, Enter. The bundle is a plist and a shell script, no
# packages: the script runs `node cli.mjs window --focus` from this
# checkout through the login shell, as a terminal would, which opens the
# window, or brings the open one forward. The app takes no Dock place of its
# own (LSUIElement); the window does.
#
#   launcher/make-app.sh [--out DIR] [--dir STATE_DIR] [--window-args 'ARGS']
#
#   --out          where the .app goes (default ~/Applications, where
#                  Spotlight finds it)
#   --dir          a state dir baked in (default: the desk's own)
#   --window-args  more arguments for the window (a test's off-screen run)
#
# The checkout is the one this script is in, by its path: build it again
# after moving the checkout. Its log is launcher.log in the state dir.
set -euo pipefail

root="$(cd -P "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
out="$HOME/Applications"
state=""
window_args=""
while [ $# -gt 0 ]; do
	case "$1" in
		--out) out="$2"; shift 2 ;;
		--dir) state="$2"; shift 2 ;;
		--window-args) window_args="$2"; shift 2 ;;
		*) echo "usage: make-app.sh [--out DIR] [--dir STATE_DIR] [--window-args 'ARGS']" >&2; exit 2 ;;
	esac
done

app="$out/Desk Surface.app"
rm -rf "$app"
mkdir -p "$app/Contents/MacOS"

cat > "$app/Contents/Info.plist" << 'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleName</key><string>Desk Surface</string>
	<key>CFBundleDisplayName</key><string>Desk Surface</string>
	<key>CFBundleIdentifier</key><string>local.desk-surface.launcher</string>
	<key>CFBundleExecutable</key><string>desk-surface</string>
	<key>CFBundlePackageType</key><string>APPL</string>
	<key>CFBundleVersion</key><string>1</string>
	<key>LSUIElement</key><true/>
</dict>
</plist>
PLIST

q() { printf "'%s'" "${1//\'/\'\\\'\'}"; }
dir_arg=""
[ -z "$state" ] || dir_arg="--dir $(q "$state")"
log_dir="${state:-\${XDG_STATE_HOME:-\$HOME/.local/state}/desk-surface}"
[ -z "$state" ] || log_dir="$(q "$state")"

cat > "$app/Contents/MacOS/desk-surface" << SCRIPT
#!/bin/bash
# Made by desk-surface/launcher/make-app.sh: build it again rather than edit it.
log_dir=$log_dir
mkdir -p "\$log_dir"
exec "\${SHELL:-/bin/zsh}" -l -i -c 'cd "\$1" && shift && exec node cli.mjs window --focus "\$@"' desk-surface $(q "$root") $dir_arg ${window_args:+--window-args $(q "$window_args")} >> "\$log_dir/launcher.log" 2>&1 < /dev/null
SCRIPT
chmod +x "$app/Contents/MacOS/desk-surface"
echo "$app"
