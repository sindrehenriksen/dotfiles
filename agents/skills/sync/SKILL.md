---
name: sync
description: 'Sync dotfiles repo from origin and apply changes locally. USE FOR: pull, sync, update dotfiles, apply latest changes. DO NOT USE FOR: pushing changes, committing.'
allowed-tools: Read, Grep, Glob, Bash
---

<!-- Repo-specific skill — not symlinked globally. Available via .claude/skills/ in the dotfiles repo. -->

# Sync Dotfiles

Pull latest from origin and apply locally: what is mechanical and easy to undo is done, and the rest is left and reported with what it would take.

## Upstream check

Before pulling, and for every checkout the sync covers (this repo's main checkout here; a layer skill can add its own), say where it stands against its upstream:

1. `git -C <checkout> fetch --all --prune`.
2. **New upstream:** `git -C <checkout> log --oneline HEAD..@{u}`.
3. **Local and unpushed:** `git -C <checkout> log --oneline @{u}..HEAD`, plus uncommitted changes from `git -C <checkout> status --short`, and the branch it is on when that is not the one it should be parked on.

Report each in a line: up to date, N new upstream, N local and unpushed, dirty, or diverged. A fetch that fails (no network, an expired credential) is said as such, never read as "up to date".

## Pull

From the upstream check's state of each checkout:

1. **Clean + fast-forwardable**: `git -C <checkout> pull --ff-only`
2. **Clean + diverged, the dotfiles checkout only**: `git -C <checkout> pull --rebase`, which puts its own unpushed commits on top of the upstream. A rebase that conflicts is aborted (`git -C <checkout> rebase --abort`) and reported.
3. **Uncommitted changes, or any other diverged checkout**: left as it is, since a stash, a reset or another rebase can lose or hide work, another session's included.

Pushing follows each repo's own instructions.

## Apply

Review the pulled diff and apply what's needed:

- **Symlinks**: `bash ~/dotfiles/install_symlinks.sh` (the script needs bash, and sets nothing the shell has to keep). If a target exists as a regular file, compare — back up and replace if repo version is a superset, otherwise report. The script only adds links, so a rename or removal upstream leaves a dangling one: after a pull that renamed anything, check `find -L ~/.claude*/skills ~/.agents/skills -maxdepth 1 -type l` (which also works on macOS and covers every seat) and remove only those whose source the pull deleted, leaving links that point outside dotfiles alone.
- **Setup scripts** (`setup.sh`): name the affected sections and what they would install, for the user to run.
- **Shell configs**: nudge user to reload shell or source the changed file.
- **Tool configs** (nvim plugins, ghostty, etc.): note if restart/reload/install is needed.
- **Desk surface** (`desk-surface/`): when it is running, `node desk-surface/cli.mjs update --dry-run` says what the pull needs taken in, and `update` does it without losing a session (npm ci included); a holder change waits for `update --holder` at a quiet moment, the user's call.
- **Quick wins**: if something is easy to verify (alias, keybinding, setting), test it or prompt the user to.

## Finish

Summarize: the upstream check per checkout, commits pulled, what was applied, what was left (every checkout left unpulled included) with what it would take, a recommendation for each judgement call, and manual steps remaining.
