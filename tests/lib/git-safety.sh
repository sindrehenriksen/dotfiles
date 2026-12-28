# Shared safety net for every bash test in this repo that runs real git
# commands against a throwaway repo (nvim/tests/*.sh, claude/tests/*.sh,
# git-hooks/test-*.sh). Sourced, never executed.
#
# Why this exists: git-hooks/pre-commit runs these test-*.sh files FROM
# INSIDE a real `git commit`, which leaves GIT_DIR/GIT_WORK_TREE/etc
# pointing at the real repo in this process's own environment — an
# explicit GIT_DIR wins over `-C`/cwd for repo discovery, so a test that
# forgets a `-C`, or that runs `git config` instead of
# `git -C "$repo" config`, silently operates on the real repo instead of
# its own throwaway one. Separately, an un-overridden global/system git
# config is this machine's real ~/.gitconfig / /etc/gitconfig — a test
# that runs `git config --global` (rather than scoping to its own repo)
# writes into those instead of a fixture. Both are exactly how a prior
# build test wrote `user.name`/`user.email`/`desk.denylist` into the real
# ~/dotfiles/.git/config: see git log for the incident this hardens
# against.
#
# Usage, right after creating a throwaway root and before the first git
# command:
#   ROOT="$(mktemp -d)"
#   trap 'rm -rf "$ROOT"' EXIT
#   source "$HERE/../../tests/lib/git-safety.sh"
#   desk_test_git_safety_init "$ROOT"
#   ... git -C "$ROOT/whatever" ... is now safe to run ...
#
# A test that must run a git command before its own root exists yet (e.g.
# to compute this real repo's own toplevel for a guard, before creating
# anything throwaway) can call desk_test_git_env_isolate and
# desk_test_git_guard_toplevel_init directly — desk_test_git_safety_init
# calls both itself, so most tests never need them.
#
# desk_test_git_safety_init <root>:
# - refuses to continue (exit 1) unless <root> resolves (cd -P) under a
#   recognized temp dir (TMPDIR, /tmp, /private/tmp,
#   /private/var/folders, /var/folders)
# - unsets GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, GIT_OBJECT_DIRECTORY,
#   GIT_ALTERNATE_OBJECT_DIRECTORIES, GIT_CEILING_DIRECTORIES, GIT_PREFIX
#   — whatever an outer real `git commit` left in this process's
#   environment
# - points GIT_CONFIG_GLOBAL at a fresh file under <root> (never
#   ~/.gitconfig) and sets GIT_CONFIG_NOSYSTEM=1 (never /etc/gitconfig);
#   that file sets core.hookspath to an empty dir under <root> (so every
#   repo this test creates — including a bare remote it never configures
#   directly — gets no hooks) and a throwaway user.email/user.name (so a
#   repo that skips its own `git config user.*` still gets to commit)
# - exports DESK_TEST_GIT_GUARD_REAL_TOPLEVEL, this real repo's own
#   toplevel, for desk_test_guard_not_real_repo / desk_test_assert_repo_under_root
#
# desk_test_assert_repo_under_root <repo> <root>: call before the first
# git command against each repo a test creates (the notes repo, a bare
# remote, ...) — refuses (exit 1) unless <repo> resolves under <root>.
#
# desk_test_guard_not_real_repo <dir>: second line of defense — aborts
# (exit 1) if <dir> resolves (git rev-parse --show-toplevel) to this real
# repo, in case the isolation above ever breaks anyway (a future call
# site forgets -C, an inherited GIT_DIR survives some other way, etc).

desk_test_git_env_isolate() {
	unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY \
		GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_CEILING_DIRECTORIES GIT_PREFIX
}

desk_test_git_guard_toplevel_init() {
	if [ -z "${DESK_TEST_GIT_GUARD_REAL_TOPLEVEL+x}" ]; then
		local helper_dir
		helper_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
		DESK_TEST_GIT_GUARD_REAL_TOPLEVEL="$(git -C "$helper_dir" rev-parse --show-toplevel 2> /dev/null || true)"
		export DESK_TEST_GIT_GUARD_REAL_TOPLEVEL
	fi
}

desk_test_git_safety_init() {
	local root="$1"
	if [ -z "$root" ] || [ ! -d "$root" ]; then
		printf 'desk_test_git_safety_init: not a directory: %s\n' "$root" >&2
		exit 1
	fi
	case "$(cd "$root" && pwd -P)" in
		"${TMPDIR:-/nonexistent}"* | /tmp/* | /private/tmp/* | /private/var/folders/* | /var/folders/*) : ;;
		*)
			printf 'refusing to run: root is not under a temp dir: %s\n' "$root" >&2
			exit 1
			;;
	esac

	desk_test_git_env_isolate

	local hooks_dir="$root/.desk-test-no-hooks"
	mkdir -p "$hooks_dir"
	local global_config="$root/.desk-test-gitconfig-global"
	{
		printf '[core]\n\thookspath = %s\n' "$hooks_dir"
		printf '[user]\n\temail = test@example.invalid\n\tname = Desk Test\n'
		printf '[init]\n\tdefaultBranch = main\n'
	} > "$global_config"
	export GIT_CONFIG_GLOBAL="$global_config"
	export GIT_CONFIG_NOSYSTEM=1

	desk_test_git_guard_toplevel_init
}

desk_test_assert_repo_under_root() {
	local repo="$1" root="$2"
	if [ -z "$repo" ] || [ -z "$root" ]; then
		printf 'desk_test_assert_repo_under_root: usage: <repo> <root>\n' >&2
		exit 1
	fi
	local repo_real root_real
	root_real="$(cd "$root" && pwd -P)" || exit 1
	mkdir -p "$repo"
	repo_real="$(cd "$repo" && pwd -P)" || exit 1
	case "$repo_real" in
		"$root_real" | "$root_real"/*) : ;;
		*)
			printf 'refusing to run: repo %s is not under root %s\n' "$repo" "$root" >&2
			exit 1
			;;
	esac
}

#
# Config guard (used by tests/run-all.sh — the
# belt to the rest of this file's suspenders): snapshots each of
# $DESK_GUARD_REPOS' (colon-separated repo paths) own `git config --local
# --list` before a test run and fails loudly if any changed by the end,
# regardless of which individual test caused it.
#
# desk_test_config_guard_resolve_repos <from_repo>: sets the array
# DESK_TEST_GUARD_REPOS from $DESK_GUARD_REPOS, or — if that's unset — the
# one default: <from_repo>'s main checkout (a worktree's own
# `git rev-parse --git-common-dir` always points at the main checkout's
# .git, so this resolves correctly whether <from_repo> is the main
# checkout or one of its worktrees).
desk_test_config_guard_resolve_repos() {
	local from_repo="${1:-.}"
	DESK_TEST_GUARD_REPOS=()
	if [ -n "${DESK_GUARD_REPOS:-}" ]; then
		local IFS=':'
		read -r -a DESK_TEST_GUARD_REPOS <<< "$DESK_GUARD_REPOS"
		return 0
	fi
	local common_dir
	common_dir="$(git -C "$from_repo" rev-parse --git-common-dir 2> /dev/null)" || return 1
	case "$common_dir" in
		/*) : ;;
		*) common_dir="$(cd "$from_repo" && pwd)/$common_dir" ;;
	esac
	DESK_TEST_GUARD_REPOS=("${common_dir%/.git}")
}

# desk_test_config_guard_snapshot <dest_dir> <suffix>: writes each guard
# repo's `git config --local --list` to <dest_dir>/<n>.<suffix>. Call
# once before a test run and once after, with two different suffixes.
desk_test_config_guard_snapshot() {
	local dest="$1" suffix="$2" i=0 repo
	mkdir -p "$dest"
	for repo in "${DESK_TEST_GUARD_REPOS[@]}"; do
		git -C "$repo" config --local --list > "$dest/$i.$suffix" 2> /dev/null || : > "$dest/$i.$suffix"
		i=$((i + 1))
	done
}

# desk_test_config_guard_check <dest_dir> <before_suffix> <after_suffix>:
# compares each guard repo's before/after snapshot, printing a diff for
# and naming any repo that changed. Returns non-zero if anything did.
desk_test_config_guard_check() {
	local dest="$1" before_suffix="$2" after_suffix="$3" i=0 repo changed=0
	for repo in "${DESK_TEST_GUARD_REPOS[@]}"; do
		if ! diff -u "$dest/$i.$before_suffix" "$dest/$i.$after_suffix" > "$dest/$i.diff" 2>&1; then
			printf 'GUARD FAILED: local git config changed for %s\n' "$repo" >&2
			cat "$dest/$i.diff" >&2
			changed=1
		fi
		i=$((i + 1))
	done
	return "$changed"
}

desk_test_guard_not_real_repo() {
	local dir="$1" toplevel
	toplevel="$(git -C "$dir" rev-parse --show-toplevel 2> /dev/null || true)"
	if [ -n "$toplevel" ] && [ -n "${DESK_TEST_GIT_GUARD_REAL_TOPLEVEL:-}" ] && [ "$toplevel" = "$DESK_TEST_GIT_GUARD_REAL_TOPLEVEL" ]; then
		printf "ABORT: '%s' resolves to this repo (%s) instead of a throwaway one — refusing to continue\n" "$dir" "$toplevel" >&2
		exit 1
	fi
}

#
# Real state guard (used by tests/run-all.sh,
# alongside the config guard above): every desk-lib/*.sh path (DESK_STATE_DIR,
# CLAUDE_SESSION_STORE, DESK_TICKET_CACHE, ...) already resolves through an
# env var override first, so a well-behaved test never touches real state at
# all — but a test that forgets one still silently falls through to the real
# $HOME-based default, exactly how a prior desk-scoped-read-test.sh run wrote
# a fake session record into the real ~/.local/state/claude/session-events/
# and left empty dirs under ~/.local/state/desk/ (both cleaned up by hand).
# desk_test_safe_env_init below is the actual fix (safe, temp-scoped
# defaults so forgetting an override is harmless); this is only the
# belt-and-suspenders check that nothing slipped past it regardless — same
# relationship the config guard has to each test's own isolation.
#
# Each file's path AND content hash is the comparison basis, so a test that
# rewrites an existing file in place (a reader cache, a ledger, a status
# file) is caught as well as one that adds or removes files. Directory
# mtimes are deliberately not part of it.
# Some real state changes during any test run on a machine in use: Claude
# Code's per-version lock files (`locks/`, skipped), the session queue
# (`session-queue/`, skipped: a live session leaves a message there and a
# turn starting in another takes its own away), the recorder hook's
# event files and log, which every live session appends to, and the
# reader's cache, which the nvim marks, the status line and any `resolve`
# rewrite in place, and the bell hook's per-session `input-bell-<id>`
# files, which a live session rewrites each time it rings, and desk's
# `logs/`, which only launchd writes (a desk pass logs to stderr, never to a
# file) and which a live pass skipping under the suite's hold still appends
# its line to (desk_test_live_locks_hold), and the
# approval hook's `asks-approval/` files, appended to at a live prompt. Those
# are compared by path only. The reader cache is
# keyed by config dir, so a test that reached the real cache with its own
# temp config dir still shows up as a new path. Everything else is compared
# by content.
_DESK_TEST_STATE_LIVE_APPENDED=(-path '*/session-events/*' -o -path '*/live-sessions/*' -o -path '*/session-reader-cache/*' -o -name session-recorder.log -o -name 'input-bell-*' -o -path '*/state/desk/logs/*' -o -path '*/asks-approval/*')
DESK_TEST_STATE_GUARD_DIRS=("$HOME/.local/state/claude" "$HOME/.local/state/desk")

# desk_test_state_guard_snapshot <dest_dir> <suffix>: writes each guarded
# real directory's recursive directory listing and file content hashes to
# <dest_dir>/state-<n>.<suffix>.
desk_test_state_guard_snapshot() {
	local dest="$1" suffix="$2" i=0 dir
	mkdir -p "$dest"
	for dir in "${DESK_TEST_STATE_GUARD_DIRS[@]}"; do
		{
			local skip=(\( -path "$dir/locks" -o -path "$dir/session-queue" \) -prune)
			find "$dir" "${skip[@]}" -o -type d -print 2> /dev/null | sed 's/^/d /'
			find "$dir" "${skip[@]}" -o -type f \( "${_DESK_TEST_STATE_LIVE_APPENDED[@]}" \) -print 2> /dev/null | sed 's/^/l /'
			find "$dir" "${skip[@]}" -o -type f ! \( "${_DESK_TEST_STATE_LIVE_APPENDED[@]}" \) -exec shasum -a 256 {} + 2> /dev/null | sed 's/^/f /'
		} | LC_ALL=C sort > "$dest/state-$i.$suffix"
		i=$((i + 1))
	done
}

# The config dir real sessions write their transcripts under, captured when this
# file is sourced (run-all.sh does so before desk_test_safe_env_init repoints
# CLAUDE_CONFIG_DIR at a temp dir). A session that starts mid-run adds an event
# file under session-events/, and one that rings for the first time an
# input-bell-<id> file, which is not a test touching state when that session
# has a real transcript there; a file a test fabricated has none and still trips
# the guard.
: "${DESK_TEST_REAL_CONFIG_DIR:=${CLAUDE_CONFIG_DIR:-$HOME/.claude}}"

# desk_test_state_guard_check <dest_dir> <before_suffix> <after_suffix>:
# compares each guarded directory's before/after listing, printing a diff
# for and naming any that changed. Returns non-zero if anything did.
desk_test_state_guard_check() {
	local dest="$1" before_suffix="$2" after_suffix="$3" i=0 dir changed=0
	for dir in "${DESK_TEST_STATE_GUARD_DIRS[@]}"; do
		local line path id
		while IFS= read -r line; do
			path="${line#l }"
			case "$line" in
				"l $dir/session-events/"*.jsonl | "l $dir/input-bell-"*)
					id="$(basename "$path" .jsonl)"
					id="${id#input-bell-}"
					if ! grep -qxF -- "$line" "$dest/state-$i.$before_suffix" \
						&& compgen -G "$DESK_TEST_REAL_CONFIG_DIR/projects/*/$id.jsonl" > /dev/null; then
						continue
					fi
					;;
			esac
			printf '%s\n' "$line"
		done < "$dest/state-$i.$after_suffix" > "$dest/state-$i.$after_suffix.filtered"
		mv "$dest/state-$i.$after_suffix.filtered" "$dest/state-$i.$after_suffix"
		if ! diff -u "$dest/state-$i.$before_suffix" "$dest/state-$i.$after_suffix" > "$dest/state-$i.diff" 2>&1; then
			printf 'STATE GUARD FAILED: real state under %s changed\n' "$dir" >&2
			cat "$dest/state-$i.diff" >&2
			changed=1
		fi
		i=$((i + 1))
	done
	return "$changed"
}

# The scheduled desk passes run live from this working tree while the suite
# runs (the follow pass every quarter hour) and write the real state the guard
# above watches. run-all.sh holds their locks for the whole run, so no live
# pass writes under the guard: a follow pass that fires meanwhile gives up
# after its minute's wait and the next one fetches from its own last success,
# and a morning or weekly pass waits out the suite (its wait is half an hour)
# and then runs. Captured from $HOME when sourced, like the guard's own
# directories, since the live passes don't set DESK_STATE_DIR.
DESK_TEST_LIVE_LOCK_DIR="$HOME/.local/state/desk/lock"
_DESK_TEST_LIVE_LOCK_FDS=(7 8)
_DESK_TEST_LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# desk_test_live_locks_hold <max_wait_secs> [poll_secs]: takes the runner's
# and the follow pass's locks in $DESK_TEST_LIVE_LOCK_DIR, waiting for a live
# pass that holds one. Returns 1, holding neither, when it gave up. Call in
# the shell that should hold them, never a subshell.
desk_test_live_locks_hold() {
	local wait="$1" poll="${2:-5}"
	# shellcheck source=../../claude/desk-lib/lock.sh
	source "$_DESK_TEST_LIB_DIR/../../claude/desk-lib/lock.sh"
	local names=("$DESK_LOCK_NAME" "$DESK_FOLLOW_LOCK_NAME") i
	for i in 0 1; do
		if ! DESK_LOCK_DIR="$DESK_TEST_LIVE_LOCK_DIR" DESK_LOCK_NAME="${names[$i]}" \
			DESK_LOCK_FD="${_DESK_TEST_LIVE_LOCK_FDS[$i]}" \
			DESK_LOCK_MAX_WAIT_SECS="$wait" DESK_LOCK_POLL_SECS="$poll" desk_lock_acquire; then
			desk_test_live_locks_release
			return 1
		fi
	done
}

# Also what each suite's subshell runs first: closing its inherited copies
# leaves the parent's hold in place, and keeps anything a test leaves
# running from locking the live passes out after the suite ends.
desk_test_live_locks_release() {
	local fd
	for fd in "${_DESK_TEST_LIVE_LOCK_FDS[@]}"; do eval "exec $fd>&-"; done
}

# desk_test_safe_env_init <dest_dir>: the actual fix, not just the check —
# exports temp-scoped defaults for every real path a desk-lib test can
# forget to override (DESK_STATE_DIR and everything common.sh derives from
# it, CLAUDE_SESSION_STORE, CLAUDE_SESSION_RECORDER_LOG,
# CLAUDE_SESSION_READER_CACHE, DESK_TICKET_CACHE, DESK_STATUS_FILE,
# CLAUDE_CONFIG_DIR, XDG_STATE_HOME), plus refusing stubs for the executables a forgotten
# override would otherwise let a test actually run for real (DESK_CLAUDE_BIN
# — a live model call; LOGIN_EXPIRY_CLAUDE_BIN — a real login looked up;
# MODEL_USAGE_CLAUDE_BIN — a real usage read, from a status line render;
# DESK_NOTIFY_BIN — a real desktop notification; DESK_OPEN_TAB_BIN/DESK_FOCUS_TAB_BIN/DESK_CLOSE_TAB_BIN/
# DESK_OPEN_URL — a real tab focused or closed, or a URL opened;
# DESK_WINDOW_BIN — the user's window resized, by the review overview;
# DESK_GHOSTTY_BIN — a real window, through the Linux tab helpers;
# DESK_INHIBIT_BIN — a real sleep inhibitor, which the runner then logs as
# not taken and goes on without) and an
# empty reader for DESK_READER, so
# a lookup that was never stubbed sees no sessions instead of the user's real ones.
# Call once, before the first suite/test runs; every value here is still just a default; a suite that
# sets its own (as most already do) overrides it the ordinary way.
desk_test_safe_env_init() {
	local dest="$1"
	mkdir -p "$dest/state" "$dest/claude-config" "$dest/bin"

	local stub
	for stub in claude desk-open-tab.sh desk-focus-tab.sh desk-close-tab.sh desk-window.sh open-url ghostty systemd-inhibit \
		brew ghostty-app notify detach; do
		{
			printf '#!/usr/bin/env bash\n'
			printf 'echo "refusing stub ($0): this test never overrode the env var pointing at it — refusing to run for real" >&2\n'
			printf 'exit 1\n'
		} > "$dest/bin/$stub"
		chmod +x "$dest/bin/$stub"
	done

	printf '#!/usr/bin/env bash\nexit 0\n' > "$dest/bin/session-status.sh"
	chmod +x "$dest/bin/session-status.sh"

	export DESK_STATE_DIR="$dest/state"
	export CLAUDE_SESSION_READER_CACHE="$dest/state/session-reader-cache"
	export DESK_READER="$dest/bin/session-status.sh"
	export DESK_FOCUS_TAB_BIN="$dest/bin/desk-focus-tab.sh"
	export DESK_CLOSE_TAB_BIN="$dest/bin/desk-close-tab.sh"
	export CLAUDE_SESSION_STORE="$dest/state/session-events"
	export CLAUDE_SESSION_RECORDER_LOG="$dest/state/session-recorder.log"
	export DESK_TICKET_CACHE="$dest/state/ticket-status.json"
	export DESK_STATUS_FILE="$dest/state/status.json"
	export DESK_QUEUE_DIR="$dest/state/session-queue"
	export CLAUDE_CONFIG_DIR="$dest/claude-config"
	export DESK_CLAUDE_BIN="$dest/bin/claude"
	export LOGIN_EXPIRY_CLAUDE_BIN="$dest/bin/claude"
	export MODEL_USAGE_CLAUDE_BIN="$dest/bin/claude"
	export DESK_NOTIFY_BIN="$dest/bin/notify"
	export XDG_STATE_HOME="$dest/state/xdg"
	export DESK_OPEN_TAB_BIN="$dest/bin/desk-open-tab.sh"
	export DESK_WINDOW_BIN="$dest/bin/desk-window.sh"
	export DESK_OPEN_URL="$dest/bin/open-url"
	export DESK_GHOSTTY_BIN="$dest/bin/ghostty"
	export DESK_INHIBIT_BIN="$dest/bin/systemd-inhibit"
	export GHOSTTY_UPDATE_BREW="$dest/bin/brew"
	export GHOSTTY_UPDATE_APP_BIN="$dest/bin/ghostty-app"
	export GHOSTTY_UPDATE_NOTIFY_BIN="$dest/bin/notify"
	export GHOSTTY_UPDATE_DETACH_BIN="$dest/bin/detach"
	# Never the machine-local default config, which names a real instance.
	export DESK_CONFIG_DEFAULT="$dest/no-desk-config.json"
}
