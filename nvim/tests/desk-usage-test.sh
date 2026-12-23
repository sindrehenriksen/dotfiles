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
export XDG_CONFIG_HOME="$ROOT/xdg-config"
export DESK_CONFIG="$ROOT/config.json"
export DESK_STATE_DIR="$ROOT/desk-state"
STATE="$XDG_STATE_HOME/claude"
mkdir -p "$STATE" "$XDG_CONFIG_HOME"
# The models' own limits are off by default; all but the last cases run with them on.
: > "$XDG_CONFIG_HOME/claude-model-limits"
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
echo "$NOW 61 $((NOW + 6 * 86400 - 604800))" > "$STATE/strong-share-a"
# Seat b: its week's reset passed since it was seen. Seat c: a share and no usage.
printf '{"seen_at":%d,"windows":{"seven_day":{"used_percentage":50,"resets_at":%d}}}\n' "$((NOW - 3600))" "$((NOW - 60))" > "$STATE/usage-b.json"
echo "$NOW 12" > "$STATE/strong-share-c"
# Seat e: weekly 52% used with a 95% share; its share is for another week, then a trailing one.
printf '{"seen_at":%d,"windows":{"seven_day":{"used_percentage":52,"resets_at":%d}}}\n' "$NOW" $((NOW + 86400)) > "$STATE/usage-e.json"
echo "$NOW 95 $((NOW + 86400 - 604800))" > "$STATE/strong-share-e"
printf '{"seen_at":%d,"windows":{"seven_day":{"used_percentage":44}}}\n' "$NOW" > "$STATE/usage-f.json"
echo "$NOW 64" > "$STATE/strong-share-f"
printf '{"seen_at":%d,"windows":{"seven_day":{"used_percentage":44,"resets_at":%d}}}\n' "$NOW" $((NOW + 86400)) > "$STATE/usage-g.json"
echo "$NOW 64 1" > "$STATE/strong-share-g"
# Seat d: a window with no known reset, seen two days ago.
printf '{"seen_at":%d,"windows":{"other":{"used_percentage":5}}}\n' "$((NOW - 2 * 86400))" > "$STATE/usage-d.json"
: > "$STATE/strong-share-a.123"
mkdir "$STATE/strong-share-a.lock"

desk_write_usage "$OUT"
check "one entry per seat, a half-written file or a lock not counted" '[ "$(get "[.[].seat]")" = "[\"a\",\"b\",\"c\",\"d\",\"e\",\"f\",\"g\"]" ]'
check "a window's used and elapsed percent, from its reset" '[ "$(get ".[0].windows | [.five_hour.elapsed_percent, .seven_day.elapsed_percent, .seven_day.used_percent]")" = "[50,14.3,30]" ]'
check "the strong share and the age ride along" '[ "$(get ".[0] | [.strong_share, .stale, .age_hours]")" = "[61,false,0]" ]'
check "a passed reset is stale" '[ "$(get ".[1].stale")" = true ]'
check "a seat with a share and no usage is stale, without windows" '[ "$(get ".[2] | [.stale, .strong_share, (.windows | length)]")" = "[true,12,0]" ]'
check "an old reading with no reset is stale" '[ "$(get ".[3].stale")" = true ]'
check "no seat has a strong-tier remaining figure estimated from the share" '[ "$(get "map(has(\"strong_remaining\")) | any")" = false ]'
check "the share for the seat's current week is passed on, one made for another week is not" \
	'[ "$(get ".[4,5].strong_share")" = "$(printf "%s\n%s" 95 64)" ] && [ "$(get ".[6] | has(\"strong_share\")")" = false ]'

# How much of the week has gone follows the seat's basis, as on its status line
# (claude/usage-pace.sh): working hours on a work seat, calendar time on the
# private one. Wednesday 2026-12-02 12:00 UTC, the week resetting Monday 00:00.
rm -rf "$STATE"
mkdir -p "$STATE"
WED=1796212800
export DESK_NOW=$WED TZ=UTC
printf '{"seen_at":%d,"windows":{"seven_day":{"used_percentage":53,"resets_at":%d}}}\n' "$WED" $((WED + 388800)) > "$STATE/usage-.claude-work.json"
printf '{"seen_at":%d,"windows":{"five_hour":{"used_percentage":45,"resets_at":%d},"seven_day":{"used_percentage":39,"resets_at":%d}}}\n' \
	"$WED" $((WED + 10800)) $((WED + 388800)) > "$STATE/usage-.claude.json"
desk_write_usage "$OUT"
seat() { jq -rc --arg s "$1" ".[] | select(.seat == \$s) | $2" "$OUT"; }
check "a work seat's week counts working hours: 19 of 40 gone, 53% used is ahead" \
	'[ "$(seat .claude-work ".windows.seven_day | [.elapsed_percent, .elapsed_basis, .ahead_of_pace]")" = "[47.5,\"working_hours\",true]" ]'
check "the private seat's week counts calendar time: 60 of 168 hours gone, 39% used is not ahead" \
	'[ "$(seat .claude ".windows.seven_day | [.elapsed_percent, .elapsed_basis, .ahead_of_pace]")" = "[35.7,\"calendar\",false]" ]'
check "the five-hour window is calendar time, under the same pace rule" \
	'[ "$(seat .claude ".windows.five_hour | [.elapsed_percent, .elapsed_basis, .ahead_of_pace]")" = "[40,\"calendar\",true]" ]'

# Each model's own weekly window, from claude/model-usage.sh's reading per seat
# (model-usage-<seat>.json), by the provider's name for it and with the same pace
# fields, only while the reading is under six hours old and its reset ahead.
# Seat m: only a model reading, seven hours old. Seat n: a read that never gave
# figures. Seat p: its window's reset has passed. Seat q: read, with no per-model
# window at all.
printf '{"checked_at":%d,"seen_at":%d,"windows":{"Top":{"used_percentage":60,"resets_at":%d}}}\n' $WED $((WED - 1800)) $((WED + 388800)) > "$STATE/model-usage-.claude.json"
printf '{"checked_at":%d,"seen_at":%d,"windows":{"Top":{"used_percentage":10,"resets_at":%d}}}\n' $WED $((WED - 7 * 3600)) $((WED + 3600)) > "$STATE/model-usage-m.json"
printf '{"checked_at":%d,"seen_at":null,"error":"x"}\n' $WED > "$STATE/model-usage-n.json"
printf '{"checked_at":%d,"seen_at":%d,"windows":{"Top":{"used_percentage":10,"resets_at":%d}}}\n' $WED $((WED - 60)) $((WED - 30)) > "$STATE/model-usage-p.json"
printf '{"checked_at":%d,"seen_at":%d,"windows":{}}\n' $WED $((WED - 60)) > "$STATE/model-usage-q.json"
: > "$STATE/model-usage-.claude.json.123"
desk_write_usage "$OUT"
check "a seat with only a model reading is listed, a half-written one is not" \
	'[ "$(get "[.[].seat]")" = "[\".claude\",\".claude-work\",\"m\",\"n\",\"p\",\"q\"]" ]'
check "a model's own week, by its name, with its pace: 60% used with 35.7% gone is ahead" \
	'[ "$(seat .claude ".model_windows.Top | [.used_percent, .resets_at, .elapsed_percent, .elapsed_basis, .ahead_of_pace]")" = "[60,$((WED + 388800)),35.7,\"calendar\",true]" ]'
check "with the reading's age" '[ "$(seat .claude ".model_windows_age_hours")" = 0.5 ]'
check "a work seat's model window counts its working hours, as its week does" \
	'printf "{\"checked_at\":%d,\"seen_at\":%d,\"windows\":{\"Top\":{\"used_percentage\":53,\"resets_at\":%d}}}\n" $WED $WED $((WED + 388800)) > "$STATE/model-usage-.claude-work.json" && desk_write_usage "$OUT" && [ "$(seat .claude-work ".model_windows.Top | [.elapsed_percent, .elapsed_basis]")" = "[47.5,\"working_hours\"]" ]'
check "an old reading, a failed read and a passed reset leave no model windows: unread" \
	'[ "$(seat m "has(\"model_windows\")"),$(seat n "has(\"model_windows\")"),$(seat p "has(\"model_windows\")")" = "false,false,false" ]'
check "a reading with no per-model window says so with an empty set" '[ "$(seat q ".model_windows")" = "{}" ]'

# desk_read_model_usage: with the config's usage_read, a read per listed config dir
# (by default the one desk runs under) before usage.json is written.
FIXTURE="$HERE/../../claude/tests/fixtures/model-usage/get-usage-response.jsonl"
printf '#!/usr/bin/env bash\nprintf "%%s\\n" "${CLAUDE_CONFIG_DIR:-}" >> "%s/reads"\nid=$(jq -r .request_id)\njq -c --arg id "$id" ".response.request_id = \\$id" "%s"\n' "$ROOT" "$FIXTURE" > "$ROOT/claude"
chmod +x "$ROOT/claude"
export DESK_CLAUDE_BIN="$ROOT/claude"
rm -rf "$STATE"
mkdir -p "$STATE"
R=1796421599
desk_read_model_usage ''
check "no usage_read: no read" '[ ! -e "$ROOT/reads" ]'
desk_read_model_usage "{\"config_dirs\":[\"$ROOT/seat-x\"]}"
check "a read under each listed config dir" '[ "$(cat "$ROOT/reads")" = "$ROOT/seat-x" ] && [ "$(jq -c .windows "$STATE/model-usage-seat-x.json")" = "{\"Fable\":{\"used_percentage\":72,\"resets_at\":$R}}" ]'
mkdir -p "$ROOT/dest"
CLAUDE_CONFIG_DIR="$ROOT/seat-y" desk_seed_named_file usage.json "$ROOT/dest" '{"usage_read":{}}'
check "seeding usage.json reads the seat desk runs under first, and carries its figure" \
	'[ "$(tail -n1 "$ROOT/reads")" = "$ROOT/seat-y" ] && [ "$(jq -c ".[] | select(.seat == \"seat-y\") | .model_windows.Fable | [.used_percent, .resets_at]" "$ROOT/dest/usage.json")" = "[72,$R]" ]'

# Off, as by default: no read, and no share or model window in the input.
rm "$XDG_CONFIG_HOME/claude-model-limits"
rm "$ROOT/reads"
printf '{"seen_at":%d,"windows":{"seven_day":{"used_percentage":30,"resets_at":%d}}}\n' $WED $((WED + 388800)) > "$STATE/usage-a.json"
echo "$WED 61 $((WED + 388800 - 604800))" > "$STATE/strong-share-a"
echo "$WED 12" > "$STATE/strong-share-c"
CLAUDE_CONFIG_DIR="$ROOT/seat-y" desk_seed_named_file usage.json "$ROOT/dest" '{"usage_read":{}}'
check "off: seeding usage.json starts no usage read" '[ ! -e "$ROOT/reads" ]'
check "off: no share, no model windows, and no seat from their files alone" \
	'[ "$(jq -c "[[.[].seat], (map(has(\"strong_share\") or has(\"model_windows\")) | any)]" "$ROOT/dest/usage.json")" = "[[\"a\"],false]" ]'

printf '\n%d passed, %d failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
