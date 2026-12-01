#!/usr/bin/env bash
# The usage input (desk_write_usage in claude/desk-lib/steps.sh): one entry per
# seat from the status line's state files, with the share of each window gone,
# and stale marked when no usage was seen, a reset has passed or an old reading
# has no reset. No live model call.
set -u

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LIB="$HERE/../../claude/desk-lib"

pass=0
fail=0
check() { if eval "$2"; then pass=$((pass + 1)); printf 'ok   - %s\n' "$1"; else fail=$((fail + 1)); printf 'FAIL - %s\n' "$1"; fi; }

ROOT="$(mktemp -d)"
trap 'rm -rf "$ROOT"' EXIT
export XDG_STATE_HOME="$ROOT/state"
export DESK_CONFIG="$ROOT/config.json"
STATE="$XDG_STATE_HOME/claude"
mkdir -p "$STATE"
# shellcheck source=/dev/null
source "$LIB/common.sh"
# shellcheck source=/dev/null
source "$LIB/steps.sh"

NOW=1800000000
export DESK_NOW=$NOW
OUT="$ROOT/usage.json"
get() { jq -rc "$1" "$OUT"; }

desk_write_usage "$OUT"
check "no seats: an empty list" '[ "$(get "length")" = 0 ]'

# Seat a: a day into its week, a reset ahead of both windows.
printf '{"seen_at":%d,"windows":{"five_hour":{"used_percentage":10,"resets_at":%d},"seven_day":{"used_percentage":30,"resets_at":%d}}}\n' \
	"$NOW" $((NOW + 9000)) $((NOW + 6 * 86400)) > "$STATE/usage-a.json"
echo "$NOW 61" > "$STATE/strong-share-a"
# Seat b: its week's reset passed since it was seen. Seat c: a share and no usage.
printf '{"seen_at":%d,"windows":{"seven_day":{"used_percentage":50,"resets_at":%d}}}\n' "$((NOW - 3600))" "$((NOW - 60))" > "$STATE/usage-b.json"
echo "$NOW 12" > "$STATE/strong-share-c"
# Seat d: a window with no known reset, seen two days ago.
printf '{"seen_at":%d,"windows":{"other":{"used_percentage":5}}}\n' "$((NOW - 2 * 86400))" > "$STATE/usage-d.json"
: > "$STATE/strong-share-a.123"
mkdir "$STATE/strong-share-a.lock"

desk_write_usage "$OUT"
check "one entry per seat, a half-written file or a lock not counted" '[ "$(get "[.[].seat]")" = "[\"a\",\"b\",\"c\",\"d\"]" ]'
check "a window's used and elapsed percent, from its reset" '[ "$(get ".[0].windows | [.five_hour.elapsed_percent, .seven_day.elapsed_percent, .seven_day.used_percent]")" = "[50,14.3,30]" ]'
check "the strong share and the age ride along" '[ "$(get ".[0] | [.strong_share, .stale, .age_hours]")" = "[61,false,0]" ]'
check "a passed reset is stale" '[ "$(get ".[1].stale")" = true ]'
check "a seat with a share and no usage is stale, without windows" '[ "$(get ".[2] | [.stale, .strong_share, (.windows | length)]")" = "[true,12,0]" ]'
check "an old reading with no reset is stale" '[ "$(get ".[3].stale")" = true ]'

printf '\n%d passed, %d failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
