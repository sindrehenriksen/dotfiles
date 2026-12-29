---
name: browser
description: 'Driving a browser: which tool (Playwright MCP vs agent-browser CLI), which engine and viewport, and the agent-browser command reference. Read BEFORE the first browser action. USE FOR: web scraping, form filling, UI testing, screenshots, any browser automation. DO NOT USE FOR: API calls, curl requests, non-browser tasks; whether to drive a browser at all (the global instructions gate that).'
argument-hint: 'what to do in the browser (e.g. "go to example.com and take a screenshot")'
allowed-tools: Bash, Read
---

# Browser Automation

Covers *how* to drive a browser. Whether to drive one at all — local vs deployed, backend-first, and the rule against unannounced auth windows — is gated by the global instructions.

## Choosing a tool

- **Playwright MCP is the default for the main session's own work.** More reliable click targeting, cleaner JS evaluation, inline screenshots, ~30% fewer round-trips. The MCP is registered to run headless with a 10 minute idle timeout, on Playwright's own Chrome for Testing on macOS and the installed Google Chrome on Linux; still close the browser when done. On macOS, never point it at Google Chrome (`--browser chrome`, or the Google Chrome app as `--executable-path`): while the user's own Chrome is not running, macOS takes the agents' copy for it and sends links and Dock clicks to it.
- **With Playwright MCP, chain its stock tools**: navigate, click, fill, wait, resize, a screenshot with `filename`, `browser_evaluate` for anything read or measured in the page, and the storage and network tools where a project's `--caps` enables them. `browser_run_code_unsafe` runs arbitrary code in the server process on this machine, so it can have no allow rule and every call waits for review: it is for what the stock tools cannot do, such as the page clock, real touch, or a route handler with logic. Never use it to reach through the page object into Playwright's internals, launch or connect a second browser, or run a script file. A flow that needs the clock, touch or custom routing throughout is better written as a scratch spec in the product repo and run through that repo's e2e command.
- **A subagent's own checks run headless, with the `agent-browser` CLI and a session name of its own**: `--session <name>` on every command. Subagents share their session's one Playwright browser and cannot see who else is using it, so each takes its own rather than asking whether it is alone; without a name, `agent-browser` shares one too. The exception is a project whose `.mcp.json` runs Playwright headless on an engine `agent-browser` lacks (WebKit): there the session that launches the agents gives that browser to one at a time, and says so in the brief.
- **A tab that hangs in headless `agent-browser` after a repeated key press says nothing about the page.** On macOS its bundled Chrome for Testing (147 and 151 seen) hangs on the second press of a key, on any page. Point `AGENT_BROWSER_EXECUTABLE_PATH` at a newer Chromium, such as the one Playwright installed, before looking for a fault in the app.
- **A window takes the user's focus, so one opens only when the user is there and needed, or asked to watch.** Playwright has none; use `agent-browser --headed`, or the user's own Chrome through the Claude extension where they are already signed in. **It closes as soon as they are not needed any more, and the rest runs headless**: open it with `--session <name> --restore --headed`, `close` it, and go on with `--session <name> --restore`, which keeps cookies and storage. `agent-browser` refuses other commands to a session with a window open; `--user-watching` lets them through, for a user who asked to watch and for nothing else. The global instructions' rule on announcing it first still holds. A page meant for the user to look at is opened in their own browser (`open <url>`), and only when they asked to see it.
- **Unattended runs** (scheduled agents, `claude -p`) use `agent-browser` too, since MCP may be unavailable there.

## Choosing engine and viewport

Pick for the target, not by default. Desktop Chromium at desktop size is a claim about what the check is evidence for; mobile-first work wants a phone viewport, and an iOS target wants WebKit (every iOS browser, installed PWAs included, runs it). A project can pin this in its own `.mcp.json`. Say what the chosen engine still can't show, so a green run isn't read as more than it is.

**WebKit is one install away, so "no WebKit here" is not a result.** Install the WebKit build for the Playwright the MCP is pinned to (the version is in `~/dotfiles/claude/register-mcp.sh`): `npx -y playwright@<version> install webkit`. The MCP itself is pinned to Chrome for Testing, so select WebKit by pinning the project's own `.mcp.json` to it (`--browser webkit --device "<phone>"`), or in a Playwright spec kept in the repo, where `devices` gives the phone profile and `locator.tap()` real touch. Not from the run-code tool or an inline `node -e`: both wait for review on every call. This is macOS WebKit with a phone viewport and touch, not iOS Safari: a tap on a real phone is still the last word. Plain Tab skips links in WebKit, as in Safari; use Alt+Tab.

## Checking a page you changed

Before the user is asked to look, open the page and the way a person gets to it, at each size it is used at (desktop and phone unless the project says otherwise), and check that:

- the change is what was asked for, with realistic values, long ones included, and nothing overlaps, is cut off or scrolls sideways;
- the states it touches hold: loading (answer the request late), empty, a failed request (block it), and each role, theme and language that shows it differently;
- Tab reaches what is new, with visible focus (the rest is `accessibility-check`), and the console has no new error.

When something looks off, look at the same place without the change to see whether the change did it. Tell the user in a sentence or two what you looked at, what looks off and which states you did not see. **Show a screenshot only when seeing the page helps them**: a new or clearly changed look, a matter of taste, a fault hard to put in words.

## When to Use

- Open a webpage and interact with it (click, fill forms, scrape text)
- Take screenshots or PDFs of web pages
- Automate multi-step browser workflows
- Test a web UI or verify page content
- Scrape or extract data from a website

Everything below is the `agent-browser` CLI reference — with Playwright MCP, use its own tools instead.

## Core Workflow

1. **Open** a page: `agent-browser open <url>`
2. **Inspect** the page: `agent-browser snapshot` (returns accessibility tree with `@eN` element refs)
3. **Interact** using element refs from the snapshot: `click @e2`, `fill @e3 "text"`, etc.
4. **Extract** data: `agent-browser get text @e1`, `agent-browser get title`, `agent-browser get url`
5. **Capture** output: `agent-browser screenshot [path]` or `agent-browser pdf <path>`
6. **Close** when done: `agent-browser close`

## Key Principles

- **Always snapshot before interacting.** The snapshot gives you `@eN` element references needed for clicks, fills, and reads. Never guess selectors — use the snapshot.
- **Use `--annotate` screenshots for debugging.** `agent-browser screenshot --annotate` overlays element labels on the screenshot so you can visually verify targets.
- **Wait for dynamic content.** Use `agent-browser wait` commands before interacting with elements that load asynchronously.
- **Close the browser when done.** Always run `agent-browser close` at the end.
- **Handle errors gracefully.** If a command fails, take a snapshot or screenshot to diagnose, then retry with corrected selectors.

## Command Reference

### Navigation & Interaction

```bash
agent-browser open <url>                    # Navigate to URL
agent-browser click <sel>                   # Click element
agent-browser click <sel> --new-tab         # Click, opening in new tab
agent-browser dblclick <sel>                # Double-click
agent-browser fill <sel> "<text>"           # Clear field and fill
agent-browser type <sel> "<text>"           # Type into element (appends)
agent-browser press <key>                   # Press key (Enter, Tab, Control+a)
agent-browser keyboard type "<text>"        # Real keystrokes, no selector
agent-browser hover <sel>                   # Hover over element
agent-browser select <sel> <value>          # Select dropdown option
agent-browser check <sel>                   # Check checkbox
agent-browser uncheck <sel>                 # Uncheck checkbox
agent-browser scroll <dir> [px]            # Scroll (up/down/left/right)
agent-browser drag <src> <tgt>              # Drag and drop
agent-browser upload <sel> <files>          # Upload file(s)
```

### Inspection & Data Extraction

```bash
agent-browser snapshot                      # Accessibility tree with @eN refs
agent-browser screenshot [path]             # Screenshot (default: stdout)
agent-browser screenshot --annotate         # Screenshot with element labels
agent-browser screenshot --full             # Full-page screenshot
agent-browser pdf <path>                    # Save page as PDF
agent-browser get text <sel>                # Get text content
agent-browser get html <sel>                # Get innerHTML
agent-browser get value <sel>               # Get input value
agent-browser get attr <sel> <attr>         # Get attribute
agent-browser get title                     # Page title
agent-browser get url                       # Current URL
agent-browser get count <sel>               # Count matching elements
```

### Semantic Locators (find)

Use when `@eN` refs are insufficient or you need to locate by role/text/label:

```bash
agent-browser find role button click --name "Submit"
agent-browser find text "Sign In" click
agent-browser find label "Email" fill "test@test.com"
agent-browser find placeholder "Search..." fill "query"
agent-browser find testid "login-btn" click
agent-browser find nth 2 "a" text            # Get text of 2nd link
```

### Waiting

```bash
agent-browser wait <selector>               # Wait for element
agent-browser wait <ms>                     # Wait milliseconds
agent-browser wait --text "Welcome"         # Wait for text to appear
agent-browser wait --url "**/dashboard"     # Wait for URL pattern
agent-browser wait --load networkidle       # Wait for network idle
agent-browser wait "#spinner" --state hidden # Wait for element to hide
```

### Tabs

```bash
agent-browser tab                           # List tabs
agent-browser tab new [url]                 # Open new tab
agent-browser tab <n>                       # Switch to tab N
agent-browser tab close [n]                 # Close tab N
```

### Browser Settings

```bash
agent-browser set viewport <w> <h>          # Set viewport size
agent-browser set device "<name>"           # Emulate device
agent-browser set media dark                # Dark mode
agent-browser set offline on                # Go offline
agent-browser set credentials <user> <pass> # HTTP auth
```

### Network Monitoring

```bash
agent-browser network requests              # List captured requests
agent-browser network requests --filter api # Filter by URL pattern
agent-browser network requests --type xhr,fetch
agent-browser network requests --method POST
agent-browser network har start             # Start HAR recording
agent-browser network har stop [output.har] # Stop and save HAR
```

## Safety

- Do not submit real credentials unless the user explicitly provides them for this purpose.
- Do not interact with payment forms or make purchases without explicit user confirmation.
- Close the browser when the task is complete to avoid leaving sessions open.

$ARGUMENTS
