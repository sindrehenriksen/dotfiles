#!/usr/bin/env bash
# Needs bash, not sh: the platform check below uses [[ ]], which dash errors on —
# silently taking the Linux branch on macOS.

link() {
    if [ ! -e "$1" ]; then
        echo "WARNING: $1 does not exist — skipping, rather than linking to nothing"
        return 1
    fi
    if [ -e "$2" ] && ! [ -L "$2" ]; then
        echo "WARNING: $2 exists and is not a symlink — skipping"
        return 1
    fi
    ln -sfn "$1" "$2"
}

# Skills every account gets. Anything more specific belongs to the repo that
# owns it, linked by that repo's own installer into the one account it serves —
# see docs/overlays.md for why each account needs its own skills DIRECTORY.
generic_skills=(execution browser pr-description pr-review ci-debugging handoff team session desk-follow central-session dependency-updates reopen-sessions accessibility-check catch-up agent-tools)

link ~/dotfiles/.bashrc ~/.bashrc
link ~/dotfiles/.gitconfig ~/.gitconfig
link ~/dotfiles/.profile ~/.profile
link ~/dotfiles/.shellrc ~/.shellrc
mkdir -p ~/.config
link ~/dotfiles/nvim ~/.config/nvim
link ~/dotfiles/ripgrep ~/.config/ripgrep
link ~/dotfiles/.ignore ~/.ignore
link ~/dotfiles/.zprofile ~/.zprofile
link ~/dotfiles/.zshrc ~/.zshrc
mkdir -p ~/.agents/skills ~/.claude/skills
link ~/dotfiles/agents/principles.md ~/.agents/principles.md
link ~/dotfiles/agents/interface-principles.md ~/.agents/interface-principles.md
link ~/dotfiles/agents/AGENTS.md ~/.agents/AGENTS.md
for skill in "${generic_skills[@]}"; do
    link ~/dotfiles/agents/skills/"$skill" ~/.agents/skills/"$skill"
    link ~/dotfiles/agents/skills/"$skill" ~/.claude/skills/"$skill"
done
# Repo-specific skills (not global)
mkdir -p ~/dotfiles/.claude/skills
link ~/dotfiles/agents/skills/sync ~/dotfiles/.claude/skills/sync
# Git hooks (repo-local)
git -C ~/dotfiles config core.hooksPath git-hooks
# Claude Code
link ~/dotfiles/agents/AGENTS.md ~/.claude/CLAUDE.md
link ~/dotfiles/claude/settings.json ~/.claude/settings.json
link ~/dotfiles/claude/statusline.sh ~/.claude/statusline.sh
link ~/dotfiles/claude/keybindings.json ~/.claude/keybindings.json
mkdir -p ~/.claude/agents
link ~/dotfiles/claude/agents/flagged-work.md ~/.claude/agents/flagged-work.md
# Claude Code work-account config dirs (shared config symlinked from personal).
# ~/.claude-work is seat 1 and each ~/.claude-work-<n> another subscription's
# seat; the tools that enumerate sessions treat them all as one account's
# seats, so a further seat is another entry here.
for seat in ~/.claude-work ~/.claude-work-2 ~/.claude-work-3; do
    mkdir -p "$seat"
    link ~/dotfiles/agents/AGENTS.md "$seat"/CLAUDE.md
    link ~/dotfiles/claude/settings.json "$seat"/settings.json
    link ~/dotfiles/claude/keybindings.json "$seat"/keybindings.json
    link ~/.claude/plugins "$seat"/plugins
    mkdir -p "$seat"/agents
    link ~/dotfiles/claude/agents/flagged-work.md "$seat"/agents/flagged-work.md
    # Skills are the exception: each account owns its directory, so an overlay
    # repo's skills reach the one account it belongs to and no other. This used
    # to be one symlink to the personal directory, which promoted every
    # overlay's skills to both accounts — migrate it, since ln would only
    # follow it.
    [ -L "$seat"/skills ] && rm "$seat"/skills
    mkdir -p "$seat"/skills
    for skill in "${generic_skills[@]}"; do
        link ~/dotfiles/agents/skills/"$skill" "$seat"/skills/"$skill"
    done
done
# A seat's user-scope MCP servers live in its own .claude.json, so a new seat
# gets the shared ones here.
~/dotfiles/claude/register-mcp.sh

# Desk, on both platforms. The schedulers, nvim and the tab helpers reach
# these through PATH, never a repo-relative path. The tab helpers are linked
# per platform below, under the same names, so callers never ask which.
mkdir -p ~/.local/bin
for tool in desk-run desk-follow desk-propose desk-queue session-status.sh reopen-sessions.sh close-session.sh restart-session.sh session-stale.sh claude-usage-tally move-session-seat.sh claude-trust claude-resume-name agent-browser; do
    link ~/dotfiles/claude/"$tool" ~/.local/bin/"$tool"
done

if [[ "$(uname)" == "Darwin" ]]; then
    # macOS: Ghostty config
    mkdir -p ~/Library/Application\ Support/com.mitchellh.ghostty
    link ~/dotfiles/ghostty/config ~/Library/Application\ Support/com.mitchellh.ghostty/config

    # macOS: Hammerspoon config
    mkdir -p ~/.hammerspoon
    link ~/dotfiles/hammerspoon/init.lua ~/.hammerspoon/init.lua

    # macOS: desk's tab helpers, and the window bridge the review overview
    # uses, through Hammerspoon.
    for helper in desk-open-tab.sh desk-focus-tab.sh desk-close-tab.sh desk-window.sh; do
        link ~/dotfiles/hammerspoon/"$helper" ~/.local/bin/"$helper"
    done

    # macOS: updating the Ghostty cask without losing the sessions in it.
    link ~/dotfiles/claude/ghostty-update ~/.local/bin/ghostty-update

    # macOS: keyboard remapping at login — see macos/README.md
    mkdir -p ~/Library/LaunchAgents
    link ~/dotfiles/macos/com.local.KeyRemapping.plist \
         ~/Library/LaunchAgents/com.local.KeyRemapping.plist

    # macOS: Hammerspoon started again after a crash — see macos/README.md
    ~/dotfiles/macos/hammerspoon-back.sh install
else
    # Linux: Ghostty config
    mkdir -p ~/.config/ghostty
    link ~/dotfiles/ghostty/config ~/.config/ghostty/config
    link ~/dotfiles/ghostty/linux-keybinds ~/.config/ghostty/linux-keybinds

    # Linux: restarting the session a command runs in, bound to Super+Alt+R
    # in ghostty/linux-keybinds. See docs/desk.md, "Stale sessions".
    link ~/dotfiles/claude/restart-self.sh ~/.local/bin/restart-self.sh

    # Linux: systemd user manager — keeps an OOM-killed process from taking its
    # whole Ghostty tab with it. See system/README.md.
    mkdir -p ~/.config/systemd
    link ~/dotfiles/system/systemd-user.conf ~/.config/systemd/user.conf

    # Linux: Claude Code's temp dir and its weekly cleanup. Enabling the
    # timer is a one-time step in linux/README.md.
    mkdir -p ~/.config/user-tmpfiles.d
    link ~/dotfiles/linux/claude-tmp.conf ~/.config/user-tmpfiles.d/claude-tmp.conf

    # Linux: xremap keyboard layer — see linux/README.md. The binary and the
    # GNOME extension are installed separately by linux/install.sh.
    mkdir -p ~/.config/xremap ~/.config/systemd/user ~/.local/bin
    link ~/dotfiles/linux/xremap.yml ~/.config/xremap/config.yml
    link ~/dotfiles/linux/xremap.service ~/.config/systemd/user/xremap.service
    link ~/dotfiles/linux/focus-or-launch ~/.local/bin/focus-or-launch

    # Linux: desk's tab helpers, which open Ghostty windows rather than tabs.
    # See docs/desk.md.
    for helper in desk-open-tab.sh desk-focus-tab.sh desk-close-tab.sh; do
        link ~/dotfiles/linux/desk/"$helper" ~/.local/bin/"$helper"
    done

    # Linux: the desk surface's launcher (desk-surface/README.md, "On Linux").
    mkdir -p ~/.local/share/applications ~/.local/share/icons/hicolor/scalable/apps
    link ~/dotfiles/linux/desk-surface ~/.local/bin/desk-surface
    link ~/dotfiles/linux/desk-surface.desktop ~/.local/share/applications/desk-surface.desktop
    link ~/dotfiles/linux/desk-surface.svg ~/.local/share/icons/hicolor/scalable/apps/desk-surface.svg

    # Linux: window placement grid. GNOME only loads an extension whose
    # directory name matches its uuid, hence the rename in the link.
    mkdir -p ~/.local/share/gnome-shell/extensions
    link ~/dotfiles/linux/gnome-extension \
         ~/.local/share/gnome-shell/extensions/window-grid@sihen.local
fi
