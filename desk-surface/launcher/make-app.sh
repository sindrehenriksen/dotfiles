#!/usr/bin/env bash
# Builds "Desk Surface.app", so the window opens like any other app: Cmd +
# Space, its name, Enter. The bundle runs `node cli.mjs window --focus` from
# this checkout through the login shell, as a terminal would, which opens
# the window, or brings the open one forward. The app takes no Dock place of
# its own (LSUIElement); the window does.
#
#   launcher/make-app.sh [--out DIR] [--dir STATE_DIR] [--window-args 'ARGS'] [--checkout DIR]
#
#   --out          where the .app goes (default ~/Applications, where
#                  Spotlight finds it)
#   --dir          a state dir baked in (default: the desk's own)
#   --window-args  more arguments for the window (a test's off-screen run)
#   --checkout     the desk-surface folder the app runs (default the one
#                  this script is in), so a worktree can build the main
#                  checkout's launcher
#
# The executable is a small compiled stub (cc, from the Command Line Tools)
# that runs Contents/Resources/launch.sh, so Launch Services registers a
# native app rather than one with no platform. The icon is drawn by
# launcher/icon.swift at every size an .icns holds and put together by
# iconutil: a dark squircle with the desk's layout on it, which the
# window's Dock icon shows too (app/main.mjs, dockIcon). The bundle is
# signed ad hoc and registered with Launch Services and Spotlight, so it is
# found at once.
#
# A build again replaces the bundle's contents but keeps the bundle itself.
# Spotlight keeps an app's use on the bundle, and shows a matching app with
# none only while typing, then drops it from the settled results; a bundle
# made anew would lose it at every setup.sh run. So a first build shows up
# for good only once the app has been opened, from Finder or with
# `open -a "Desk Surface"`.
#
# The checkout is baked in by its path: build it again after moving it. Its
# log is launcher.log in the state dir.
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
		--checkout) root="$(cd -P "$2" && pwd)"; shift 2 ;;
		*) echo "usage: make-app.sh [--out DIR] [--dir STATE_DIR] [--window-args 'ARGS'] [--checkout DIR]" >&2; exit 2 ;;
	esac
done

command -v cc > /dev/null || { echo "make-app.sh: no cc; install the Command Line Tools (xcode-select --install)" >&2; exit 1; }
command -v swift > /dev/null || { echo "make-app.sh: no swift; install the Command Line Tools (xcode-select --install)" >&2; exit 1; }

build="$(mktemp -d)"
trap 'rm -rf "$build"' EXIT
# The icon from this script's own folder, whichever checkout the app runs.
swift "$(dirname "${BASH_SOURCE[0]}")/icon.swift" "$build/desk-surface.iconset"
iconutil -c icns "$build/desk-surface.iconset" -o "$build/desk-surface.icns"

app="$out/Desk Surface.app"
rm -rf "$app/Contents"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp "$build/desk-surface.icns" "$app/Contents/Resources/desk-surface.icns"

cat > "$app/Contents/Info.plist" << 'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
	<key>CFBundleName</key><string>Desk Surface</string>
	<key>CFBundleDisplayName</key><string>Desk Surface</string>
	<key>CFBundleIdentifier</key><string>local.desk-surface.launcher</string>
	<key>CFBundleExecutable</key><string>desk-surface</string>
	<key>CFBundleIconFile</key><string>desk-surface</string>
	<key>CFBundlePackageType</key><string>APPL</string>
	<key>CFBundleVersion</key><string>1</string>
	<key>CFBundleShortVersionString</key><string>1.0</string>
	<key>LSUIElement</key><true/>
</dict>
</plist>
PLIST

# The stub: Contents/MacOS/desk-surface execs bash on ../Resources/launch.sh.
cat > "$build/stub.c" << 'C'
#include <libgen.h>
#include <limits.h>
#include <mach-o/dyld.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

int main(int argc, char **argv) {
	char exe[PATH_MAX], real[PATH_MAX], script[PATH_MAX];
	uint32_t size = sizeof exe;
	if (_NSGetExecutablePath(exe, &size) != 0 || !realpath(exe, real)) return 1;
	snprintf(script, sizeof script, "%s/../Resources/launch.sh", dirname(real));
	execl("/bin/bash", "bash", script, (char *)NULL);
	perror("desk-surface: exec /bin/bash");
	return 1;
}
C
cc -O2 -o "$app/Contents/MacOS/desk-surface" "$build/stub.c"

q() { printf "'%s'" "${1//\'/\'\\\'\'}"; }
dir_arg=""
[ -z "$state" ] || dir_arg="--dir $(q "$state")"
log_dir='${XDG_STATE_HOME:-$HOME/.local/state}/desk-surface'
[ -z "$state" ] || log_dir="$(q "$state")"

cat > "$app/Contents/Resources/launch.sh" << SCRIPT
#!/bin/bash
# Made by desk-surface/launcher/make-app.sh: build it again rather than edit it.
log_dir=$log_dir
mkdir -p "\$log_dir"
exec "\${SHELL:-/bin/zsh}" -l -i -c 'cd "\$1" && shift && exec node cli.mjs window --focus "\$@"' desk-surface $(q "$root") $dir_arg ${window_args:+--window-args $(q "$window_args")} >> "\$log_dir/launcher.log" 2>&1 < /dev/null
SCRIPT
chmod +x "$app/Contents/Resources/launch.sh"

codesign --force --sign - "$app" 2> /dev/null || echo "make-app.sh: ad hoc signing failed; the app still runs" >&2
# Finder and the Dock keep an icon by the bundle's date: a new one shows once
# the bundle itself has changed.
touch "$app"
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$app"
mdimport "$app" 2> /dev/null || true
echo "$app"
