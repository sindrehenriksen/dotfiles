#!/usr/bin/env bash
# Registers the shared (not org-specific) MCP servers at user scope in every
# Claude Code account config dir: ~/.claude, ~/.claude-work and each
# ~/.claude-work-<n>. A user-scope server lives in <config dir>/.claude.json,
# so each account needs its own registration. Idempotent: a dir that already
# has the server with the pinned arguments is left alone, one with other
# arguments (an older pin) is re-registered. setup.sh runs it, and so does
# install_symlinks.sh after it creates the seat dirs, so a new seat gets the
# servers; a seat created some other way gets them by running this again.
#
#   register-mcp.sh [config dir ...]   (default: every dir named above that exists)
set -u

command -v claude > /dev/null 2>&1 || { echo "register-mcp: claude is not installed, skipped" >&2; exit 0; }
command -v jq > /dev/null 2>&1 || { echo "register-mcp: jq is not installed, skipped" >&2; exit 0; }

# Playwright: pinned, since an unpinned npx fetches whatever the registry
# serves at each launch (the dependency-updates sweep moves it). It runs
# with no window (--headless), on a profile of its own, and closes after 10
# idle minutes.
# On macOS it runs Playwright's own Chrome for Testing, never Google Chrome
# (the browser skill has why). The path pins the browser revision this
# version's playwright expects (1259 for 0.0.88): bump both together, and
# install the browser with the playwright the MCP ships:
#   PLAYWRIGHT_SKIP_BROWSER_GC=1 npx -y playwright@1.67.0-alpha-2026-12-17 install chromium
# Without that variable, a Playwright install can delete browsers other
# versions use, this one included.
# On Linux it runs the installed Google Chrome: Ubuntu's AppArmor denies a
# downloaded Chrome its sandbox, so Chrome for Testing does not start there.
case "$(uname)" in
	Darwin) chrome="$HOME/Library/Caches/ms-playwright/chromium-1259/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" ;;
	Linux) chrome="/opt/google/chrome/chrome" ;;
	*)
		echo "register-mcp: no Chrome path for $(uname), skipped" >&2
		exit 0
		;;
esac
playwright_args=(-y @playwright/mcp@0.0.88 --headless --executable-path "$chrome" --idle-timeout 600000)

dirs=("$@")
if [ "${#dirs[@]}" -eq 0 ]; then
	for d in "$HOME/.claude" "$HOME/.claude-work" "$HOME"/.claude-work-[0-9]*; do
		[ -d "$d" ] && dirs+=("$d")
	done
fi

rc=0
for d in "${dirs[@]}"; do
	d="${d%/}"
	want="$(printf '%s\n' "${playwright_args[@]}" | jq -R . | jq -sc .)"
	have="$(jq -c '.mcpServers.playwright | select(.command == "npx") | .args' "$d/.claude.json" 2> /dev/null)"
	if [ "$have" = "$want" ]; then
		echo "register-mcp: ${d##*/}: playwright already registered"
		continue
	fi
	if [ -n "$(jq -r '.mcpServers.playwright // empty' "$d/.claude.json" 2> /dev/null)" ]; then
		CLAUDE_CONFIG_DIR="$d" claude mcp remove -s user playwright > /dev/null 2>&1
	fi
	if CLAUDE_CONFIG_DIR="$d" claude mcp add -s user playwright -- npx "${playwright_args[@]}" > /dev/null 2>&1; then
		echo "register-mcp: ${d##*/}: playwright registered"
	else
		echo "register-mcp: ${d##*/}: registering playwright failed" >&2
		rc=1
	fi
done
exit "$rc"
