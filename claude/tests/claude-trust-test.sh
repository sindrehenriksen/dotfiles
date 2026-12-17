#!/usr/bin/env bash
# claude-trust against work seats in a temp HOME: what sync trusts, untrusts
# and removes, what it keeps without a private list, the personal seat left
# alone, edits made under Claude Code's lock and only to `projects`, pending,
# add's routing and refusals, and forget.
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TRUST="$HERE/../claude-trust"
pass=0
fail=0
ok() { pass=$((pass + 1)); printf 'ok   - %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf 'FAIL - %s\n' "$1"; }
assert_eq() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (expected [$2], got [$3])"; fi; }
assert_has() { case "$3" in *"$2"*) ok "$1" ;; *) bad "$1 (no [$2] in [$3])" ;; esac; }

TMP="$(cd -P "$(mktemp -d)" && pwd -P)"
trap 'rm -rf "$TMP"' EXIT
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE CLAUDE_TRUST_LIST CLAUDE_TRUST_PRIVATE_LIST CLAUDE_TRUST_PRIVATE_MATCH
export HOME="$TMP/home"
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
W1="$HOME/.claude-work"
W2="$HOME/.claude-work-2"
P="$HOME/.claude"
mkdir -p "$W1" "$W2" "$P" "$HOME/pub" "$HOME/work/repo/sub" "$HOME/work/nested" "$HOME/other" "$HOME/pubrepo/inner"
git init -q "$HOME/work/repo"
git init -q "$HOME/work/nested"
git init -q "$HOME/pubrepo"
git -C "$HOME/work/repo" -c user.email=t@t -c user.name=t commit -q --allow-empty -m init
git -C "$HOME/work/repo" worktree add -q "$HOME/work/repo-wt" 2> /dev/null

PUB="$TMP/trust.list"
PRIV="$TMP/private.list"
printf '# public\n~/pub\n~/pubrepo\n' > "$PUB"
printf '~/work\n~/work/repo\n' > "$PRIV"
export CLAUDE_TRUST_LIST="$PUB"

seed() {
	jq -n --arg h "$HOME" '{
		oauthAccount: {accountUuid: "u-1"},
		numStartups: 7,
		projects: {
			($h + "/pub"): {hasTrustDialogAccepted: true, allowedTools: ["x"]},
			($h + "/work/repo/sub"): {hasTrustDialogAccepted: true, lastCost: 1},
			($h + "/work/repo-wt"): {hasTrustDialogAccepted: true},
			($h + "/work/nested"): {hasTrustDialogAccepted: true},
			($h + "/other"): {hasTrustDialogAccepted: true, mcpServers: {}},
			($h + "/gone/a"): {hasTrustDialogAccepted: true},
			($h): {allowedTools: []},
			($h + "/untrusted"): {lastCost: 2}
		}
	}' > "$1/.claude.json"
}
seed "$W1"
seed "$W2"
seed "$P"
cp "$P/.claude.json" "$TMP/personal.before"
trusted() { jq -r --arg h "$HOME/" '[.projects | to_entries[] | select(.value.hasTrustDialogAccepted == true) | .key | ltrimstr($h)] | sort | join(",")' "$1/.claude.json"; }

# Without a private list: listed folders trusted, gone ones removed, folders
# on no list kept and reported.
out="$("$TRUST" sync 2>&1)"
assert_eq "no private list: listed trusted, gone removed, the rest kept" "other,pub,pubrepo,work/nested,work/repo-wt,work/repo/sub" "$(trusted "$W1")"
assert_has "no private list: kept folders reported" "? ~/other (on no list; kept" "$out"
assert_eq "gone folder's entry removed whole" "null" "$(jq --arg k "$HOME/gone/a" '.projects[$k]' "$W1/.claude.json")"
assert_eq "personal seat untouched" "" "$(cmp -s "$TMP/personal.before" "$P/.claude.json" || echo changed)"

seed "$W1"
seed "$W2"
export CLAUDE_TRUST_PRIVATE_LIST="$PRIV"
out="$("$TRUST" sync --dry-run 2>&1)"
assert_eq "dry run writes nothing" "gone/a,other,pub,work/nested,work/repo-wt,work/repo/sub" "$(trusted "$W1")"
assert_has "dry run says would" "w1: would trust 3, untrust 2 on no list, unset 2 inside a listed repository, remove 1 gone" "$out"

out="$("$TRUST" sync 2>&1)"
rc=$?
assert_eq "sync exits 0" 0 "$rc"
assert_eq "w1 trusts exactly the lists" "pub,pubrepo,work,work/repo" "$(trusted "$W1")"
assert_eq "w2 trusts exactly the lists" "pub,pubrepo,work,work/repo" "$(trusted "$W2")"
assert_has "nested repository on no list is untrusted" "- ~/work/nested (on no list)" "$out"
assert_has "subfolder of a listed repository reported as covered" "~ ~/work/repo/sub (inside ~/work/repo)" "$out"
assert_has "worktree of a listed repository reported as covered" "~ ~/work/repo-wt (inside ~/work/repo)" "$out"
assert_eq "an existing folder keeps its entry, without the flag" '{"lastCost":1}' "$(jq -c --arg k "$HOME/work/repo/sub" '.projects[$k]' "$W1/.claude.json")"
assert_eq "a listed folder keeps its other keys" '["x"]' "$(jq -c --arg k "$HOME/pub" '.projects[$k].allowedTools' "$W1/.claude.json")"
assert_eq "a new entry is the flag alone" '{"hasTrustDialogAccepted":true}' "$(jq -c --arg k "$HOME/work" '.projects[$k]' "$W1/.claude.json")"
assert_eq "home and untrusted entries left alone" '[{"allowedTools":[]},{"lastCost":2}]' "$(jq -c --arg h "$HOME" '[.projects[$h], .projects[$h + "/untrusted"]]' "$W1/.claude.json")"
assert_eq "everything outside projects unchanged" '{"oauthAccount":{"accountUuid":"u-1"},"numStartups":7}' "$(jq -c 'del(.projects)' "$W1/.claude.json")"
assert_eq "previous content kept" "true" "$(jq --arg k "$HOME/other" '.projects[$k].hasTrustDialogAccepted' "$W1/.claude.json.claude-trust-prev")"
assert_eq "file stays private" "600" "$(stat -f %Lp "$W1/.claude.json" 2> /dev/null || stat -c %a "$W1/.claude.json")"
assert_eq "no lock or temp file left" "" "$(cd "$W1" && ls -a | grep -E '\.lock$|claude-trust\.' || true)"
assert_eq "personal seat still untouched" "" "$(cmp -s "$TMP/personal.before" "$P/.claude.json" || echo changed)"

before="$(stat -f %m "$W1/.claude.json" 2> /dev/null || stat -c %Y "$W1/.claude.json")"
cp "$W1/.claude.json" "$TMP/w1.synced"
out="$("$TRUST" sync --quiet 2>&1)"
assert_eq "a second sync is silent" "" "$out"
assert_eq "a second sync does not rewrite" "" "$(cmp -s "$TMP/w1.synced" "$W1/.claude.json" || echo changed)"

# A session trusts a folder through its dialog; the next quiet sync takes it
# off and says so.
jq --arg k "$HOME/other" '.projects[$k] = {hasTrustDialogAccepted: true}' "$W2/.claude.json" > "$TMP/j" && mv "$TMP/j" "$W2/.claude.json"
assert_eq "pending lists it with its seat" "~/other	w2" "$("$TRUST" pending)"
out="$("$TRUST" sync --quiet --seat "$W2" 2>&1)"
assert_has "quiet sync names what lost its trust" "took trust off folders on no list: w2 ~/other" "$out"
assert_eq "and it is gone" "pub,pubrepo,work,work/repo" "$(trusted "$W2")"

# The lock: held by someone else, the seat waits, then is skipped.
mkdir "$W1/.claude.json.lock"
jq --arg k "$HOME/other" '.projects[$k] = {hasTrustDialogAccepted: true}' "$W1/.claude.json" > "$TMP/j" && mv "$TMP/j" "$W1/.claude.json"
out="$(CLAUDE_TRUST_LOCK_WAIT=1 "$TRUST" sync --seat "$W1" 2>&1)"
rc=$?
assert_eq "a held lock skips the seat with exit 1" 1 "$rc"
assert_has "and says so" "stayed locked" "$out"
assert_eq "nothing written under someone else's lock" "other,pub,pubrepo,work,work/repo" "$(trusted "$W1")"
assert_eq "their lock left in place" "yes" "$([ -d "$W1/.claude.json.lock" ] && echo yes)"
(sleep 1; rmdir "$W1/.claude.json.lock") &
CLAUDE_TRUST_LOCK_WAIT=5 "$TRUST" sync --quiet --seat "$W1" > /dev/null 2>&1
rc=$?
wait
assert_eq "a lock released in time is waited for" "0 pub,pubrepo,work,work/repo" "$rc $(trusted "$W1")"

# A running session saving as Claude Code does (lock, re-read, rename) while
# syncs run: neither side loses the other's writes.
jq --arg k "$HOME/other" '.numStartups = 0 | .projects[$k] = {hasTrustDialogAccepted: true}' "$W1/.claude.json" > "$TMP/j" && mv "$TMP/j" "$W1/.claude.json"
(
	for _ in $(seq 40); do
		until mkdir "$W1/.claude.json.lock" 2> /dev/null; do sleep 0.01; done
		jq --arg k "$HOME/other" '.numStartups += 1 | .projects[$k].hasTrustDialogAccepted = true' "$W1/.claude.json" > "$W1/.claude.json.session-tmp" && mv "$W1/.claude.json.session-tmp" "$W1/.claude.json"
		rmdir "$W1/.claude.json.lock"
	done
) &
session=$!
for _ in 1 2 3 4 5; do
	"$TRUST" sync --quiet --seat "$W1" > /dev/null 2>&1
done
wait "$session"
"$TRUST" sync --quiet --seat "$W1" > /dev/null 2>&1
assert_eq "every save of the session survives the syncs" 40 "$(jq '.numStartups' "$W1/.claude.json")"
assert_eq "and the sync's change survives the session" "pub,pubrepo,work,work/repo" "$(trusted "$W1")"

# --seat takes work seats only.
out="$("$TRUST" sync --seat "$P" 2>&1)"
rc=$?
assert_eq "personal seat refused" 2 "$rc"
assert_has "with a reason" "not a work seat" "$out"

# add: routing and refusals.
mkdir -p "$HOME/work/new" "$HOME/dev/acme-thing" "$HOME/plain"
git init -q "$HOME/work/new"
out="$("$TRUST" add "$HOME/work/new" 2>&1)"
assert_eq "under a private folder: private list" "~/work/new" "$(tail -n 1 "$PRIV")"
assert_eq "and trusted on every work seat" "pub,pubrepo,work,work/new,work/repo" "$(trusted "$W2")"
out="$(CLAUDE_TRUST_PRIVATE_MATCH='acme' "$TRUST" add --dry-run "$HOME/dev/acme-thing" 2>&1)"
assert_has "matching the pattern: private list" "would add ~/dev/acme-thing to $PRIV" "$out"
out="$(CLAUDE_TRUST_PRIVATE_MATCH='acme' "$TRUST" add --public "$HOME/dev/acme-thing" 2>&1)"
assert_has "a private path refused for the public list" "belongs on the private list" "$out"
out="$("$TRUST" add "$HOME/plain" 2>&1)"
assert_eq "otherwise: public list" "~/plain" "$(tail -n 1 "$PUB")"
out="$("$TRUST" add "$HOME/pubrepo/inner" 2>&1)"
assert_has "a folder inside a repository refused" "add that instead" "$out"
out="$("$TRUST" add "$HOME/pub" 2>&1)"
assert_has "a listed folder refused" "already on the public list" "$out"
mkdir -p "$HOME/loose"
out="$(env -u CLAUDE_TRUST_PRIVATE_LIST "$TRUST" add "$HOME/loose" 2>&1)"
assert_has "no private list: public only with --public" "pass --public" "$out"
assert_eq "and nothing added" "~/plain" "$(tail -n 1 "$PUB")"
out="$(CLAUDE_TRUST_PRIVATE_LIST="$TMP/missing.list" "$TRUST" sync 2>&1)"
rc=$?
assert_eq "a private list named but missing stops the run" 1 "$rc"

# forget: scratch folders, gone or not, by the path as given.
jq --arg a "$HOME/scratch/s1" --arg b "$HOME/other" '.projects[$a] = {hasTrustDialogAccepted: true} | .projects[$b] = {hasTrustDialogAccepted: true, lastCost: 3}' "$W1/.claude.json" > "$TMP/j" && mv "$TMP/j" "$W1/.claude.json"
out="$("$TRUST" forget --seat "$W1" "$HOME/scratch/s1" "$HOME/other" 2>&1)"
assert_has "forget removes a gone folder's entry" "w1: remove ~/scratch/s1 (gone)" "$out"
assert_eq "and unsets an existing one's flag" '{"lastCost":3}' "$(jq -c --arg k "$HOME/other" '.projects[$k]' "$W1/.claude.json")"
out="$("$TRUST" forget "$HOME/pub" 2>&1)"
assert_has "forget refuses a listed folder" "take it off the list first" "$out"

printf '\n%d passed, %d failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
