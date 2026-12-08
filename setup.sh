#### Install terminal (Ghostty on both platforms)
# if mac
brew install --cask ghostty
# if linux: https://ghostty.org/docs/install

# Set zsh as default shell
sudo chsh -s $(which zsh) $USER

# install symlinks now, to set up configs early
~/dotfiles/install_symlinks.sh

#### Install font
# if mac
brew install --cask font-fira-code
# if linux (ubuntu)
sudo apt install fonts-firacode
# choose fira code in terminal preferences / ghostty config
# enable ligatures

#### Install packages
# git-delta installs a binary named `delta`; .gitconfig sets it as the pager.
# if mac
brew install eza ripgrep fzf tldr git-delta
# Intel mac: brew has no git-delta bottle and builds Rust and LLVM from source
# (a day, not minutes). delta's last Intel release is 0.18.2 — take it instead:
#   mise use -g delta@0.18.2
# mac: the desk and session scripts in claude/ need bash 4+, and macOS ships 3.2
# (docs/desk.md). Without it session-status.sh fails on `declare -A`.
brew install bash
# if linux (ubuntu)
sudo apt install eza ripgrep fzf tldr xclip git-delta

#### zsh plugins
# No plugin manager — .zshrc sources these directly. pure pulls in zsh-async.
# if mac
brew install pure zsh-autosuggestions zsh-syntax-highlighting zoxide
# if linux (ubuntu): all in universe, except pure — clone it where .zshrc
# looks. Its repo vendors async, so no separate zsh-async clone is needed.
sudo apt install zsh-autosuggestions zsh-syntax-highlighting zoxide
git clone https://github.com/sindresorhus/pure ~/.local/share/zsh/plugins/pure
# both: one-time import of the old oh-my-zsh `z` history into zoxide.
# 22.04's zoxide 0.4.3 predates `--from` and wants `zoxide import z < ~/.z`.
zoxide import --from=z ~/.z

#### mise
# if mac
brew install mise
# Intel mac: brew has no mise bottle, and building it from source pulls in
# Rust and LLVM (a day or more). Take the release binary instead, the same
# way as on Linux below, and skip the brew install:
#   curl https://mise.run | sh
# if linux (ubuntu): install build deps for compiling python from source.
# Needed because mise (as of 2026.3.9) defaults to freethreaded prebuilt
# Python builds which fail ("missing lib directory"). Compiling from source
# works. Retest prebuilt after `mise self-update` — may be fixed upstream.
sudo apt install -y build-essential libssl-dev zlib1g-dev libbz2-dev \
    libreadline-dev libsqlite3-dev libncursesw5-dev xz-utils tk-dev \
    libxml2-dev libxmlsec1-dev libffi-dev liblzma-dev
curl https://mise.run | sh
mise use --global python@3.13
mise use --global node@lts
zsh

#### pipx & python tools
# if mac
brew install pipx
# if linux
sudo apt install pipx
pipx install hatch==1.18.2

#### Hammerspoon (macOS window manager — replaces Divvy)
# if mac
brew install --cask hammerspoon
# After install: launch Hammerspoon.app, grant accessibility access
# (System Settings > Privacy & Security > Accessibility), and in Hammerspoon
# preferences enable "Launch at login" + "Automatically reload config when
# any files change". Config is symlinked via install_symlinks.sh.

#### macOS keyboard tweaks
# Key remapping (Caps Lock, fn/Ctrl swap, per-keyboard Alt/Cmd) is handled by
# macos/keyboard-remap.sh, run at login by the launch agent that
# install_symlinks.sh places. Do not use the Modifier Keys panel in System
# Settings — it writes the same property and gets overwritten. See
# macos/README.md.
#
# Caps Lock depends on Hammerspoon being installed and running: the script only
# maps it to F18, and hammerspoon/init.lua turns that into Escape.
#
# Free up Ctrl+Space (used by other tools — e.g. autosuggest-accept in zsh):
# System Settings > Keyboard > Keyboard Shortcuts... > Input Sources.
# Uncheck "Select the previous input source". Ctrl+Option+Space still
# cycles via "Select next source in Input menu".
#
# Programmer Dvorak (Roland Kaufmann's layout — not built into macOS):
#   cd /tmp
#   curl -fsSLO https://www.kaufmann.no/downloads/macos/ProgrammerDvorak-1_2_13.pkg.zip
#   unzip ProgrammerDvorak-1_2_13.pkg.zip
#   mkdir -p ~/payload && cd ~/payload
#   pax -rz -f "/tmp/Programmer Dvorak v1.2.pkg/Contents/Archive.pax.gz"
#   mkdir -p ~/Library/Keyboard\ Layouts
#   cp -R "Library/Keyboard Layouts/Programmer Dvorak.bundle" ~/Library/Keyboard\ Layouts/
#   cd ~ && rm -rf ~/payload /tmp/Programmer\ Dvorak* /tmp/ProgrammerDvorak*
# Then enable: System Settings > Keyboard > Text Input > Input Sources >
# Edit... > + > Others > Programmer Dvorak. Log out + log in if the layout
# doesn't show up immediately.

#### 1password-cli (optional)
# if mac
brew install 1password-cli
# if linux: see https://developer.1password.com/docs/cli/get-started/

#### Secrets
# Personal secrets (currently empty template):
cp ~/dotfiles/secrets/secrets.env.example ~/.secrets.env
chmod 600 ~/.secrets.env
# edit ~/.secrets.env

#### Browser automation (agent-browser)
# if mac
brew install agent-browser
# if linux
npm install -g agent-browser@0.45.0
# both: install browser binary
agent-browser install

#### Claude Code
# Use the official installer, not `brew install --cask claude-code`: the cask
# lags and may NOT carry the latest, which gates access to newer models. The
# official installer auto-updates and tracks latest.
command -v claude >/dev/null || curl -fsSL https://claude.ai/install.sh | bash

#### Desk surface (desk-surface/README.md)
# Its packages install into this checkout, which it runs from; after a pull,
# `node cli.mjs update` takes in new code, npm ci included.
(cd ~/dotfiles/desk-surface && npm ci)
# if mac: "Desk Surface.app" in ~/Applications, for Cmd + Space
~/dotfiles/desk-surface/launcher/make-app.sh

#### MCP servers (shared / non-org-specific)
# Playwright (browser automation) — kept alongside agent-browser for now.
# Pinned: an unpinned npx fetches whatever the registry serves at each
# launch. The dependency-updates sweep moves it, in every registration.

# Runs Playwright's own Chrome for Testing, never Google Chrome (a left-over
# Google Chrome window would receive the user's links), and closes it after
# 10 idle minutes. The path pins the browser revision that this MCP version's
# playwright expects (revision 1255 for 0.0.86): bump both together, and
# install the browser with the playwright the MCP ships:
#   npx -y playwright@1.66.0-alpha-2026-11-18 install chromium
# User-scoped, so available in all projects:
claude mcp add -s user playwright -- npx -y @playwright/mcp@0.0.86 --executable-path "$HOME/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" --idle-timeout 600000

#### Claude Code per-machine settings (the account's --settings overlay)
# Add this machine's resolved $TMPDIR to permissions.additionalDirectories so
# coding agents can read/write there without prompts (pairs with shared /tmp
# and /private/tmp entries in the tracked settings.json). Example:
#   echo "$TMPDIR" | sed 's:/$::'
# then add the result to the additionalDirectories array of the file named by
# CLAUDE_PERSONAL_SETTINGS or CLAUDE_WORK_SETTINGS — exported from
# ~/.shellrc.early and passed as --settings by the wrapper in .shellrc; see
# docs/overlays.md. Not a settings.local.json beside the user settings.json:
# the agent reads no such file, so a rule put there is silently lost.

#### Linux system setup (if linux)
# Keyboard layer, window grid and GNOME settings: linux/README.md, "First run".
# Power button, hibernation, OOM policy: system/README.md for install lines.
# Lenovo laptop (battery conservation, self-built kernel):
# docs/machines/lenovo-ideapad.md
