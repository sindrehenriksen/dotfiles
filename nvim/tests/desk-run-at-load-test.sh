#!/usr/bin/env bash
# A pass whose LaunchAgent has RunAtLoad starts once at login as well as at
# its calendar slots. The once-a-day guard keeps that to one run a day: a
# login run after the day's first slot time, then the next slot the same
# morning, makes one pass; the next day's login runs again. A login before
# the day's first slot belongs to the previous day's last slot, so it is a
# no-op once that day finished ok. A pass with `trigger.same_day_only` only
# ever runs a slot of the current day, which keeps the weekly pass to the
# Wednesday it missed. With `trigger.judged_runs`, a run judged or in
# progress that day in a directory of its own takes the date: the slots then
# call no model, and briefs still waiting are retired.
# Drives desk-run itself with the clock pinned through
# $DESK_NOW and a fake claude that counts calls.
set -u

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DESK_RUN="$HERE/../../claude/desk-run"

pass=0
fail=0
ok() { pass=$((pass + 1)); printf 'ok   - %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf 'FAIL - %s\n' "$1"; }
assert_eq() {
	local desc=$1 expected=$2 actual=$3
	if [ "$expected" = "$actual" ]; then ok "$desc"; else bad "$desc (expected [$expected], got [$actual])"; fi
}

ROOT="$(mktemp -d)"
trap 'rm -rf "$ROOT"' EXIT

# shellcheck source=../../tests/lib/git-safety.sh
source "$HERE/../../tests/lib/git-safety.sh"
desk_test_git_safety_init "$ROOT"

FAKEBIN="$ROOT/fakebin"
mkdir -p "$FAKEBIN"
CALLS="$ROOT/calls.log"
: > "$CALLS"
cat > "$FAKEBIN/claude" << FAKE
#!/usr/bin/env bash
echo call >> "$CALLS"
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"{}"}]}}'
echo '{"type":"result","subtype":"success","total_cost_usd":0}'
FAKE
chmod +x "$FAKEBIN/claude"
export PATH="$FAKEBIN:$PATH"
export DESK_CLAUDE_BIN=claude

STATE="$ROOT/state"
export DESK_STATE_DIR="$STATE"
export DESK_STATUS_FILE="$STATE/status.json"
export DESK_LOCK_ROOT="$STATE/lock"
export DESK_GUARD_ROOT="$STATE/guard"
export DESK_SCRATCH_ROOT="$STATE/scratch"
export DESK_LOG_DIR="$STATE/logs"
export DESK_RUNS_ROOT="$STATE/runs"
export CLAUDE_CONFIG_DIR="$ROOT/claude-config"

repo="$ROOT/notes"
desk_test_assert_repo_under_root "$repo" "$ROOT"
mkdir -p "$repo"
git -C "$repo" init -q
printf 'Section A\n' > "$repo/notes.md"
: > "$repo/reading.md"
git -C "$repo" add notes.md reading.md
git -C "$repo" commit -q -m initial
git -C "$repo" branch -M main

prompt="$ROOT/prompt.md"
echo "a generic test prompt" > "$prompt"
cfg="$ROOT/config.json"
jq -n --arg repo "$repo" --arg prompt "$prompt" --arg root "$ROOT" '{
	notes_repo: $repo,
	timezone: "UTC",
	ticket_search_tool: "none-t", mail_search_tool: "none-m",
	ticket_status_step_id: "no-t", mail_fetch_step_id: "no-m",
	files: ["notes.md", "reading.md"],
	passes: {
		morning: {
			trigger: { start_calendar_interval: [
				{ hour: 6, minute: 0 }, { hour: 7, minute: 0 }, { hour: 8, minute: 0 },
				{ hour: 9, minute: 0 }, { hour: 10, minute: 0 }, { hour: 11, minute: 0 }
			] },
			steps: [ { id: "F", kind: "fetch", prompt: $prompt, tools: ["Read"], connector: false, timeout: 30 } ]
		},
		"morning-today": {
			weekdays_only: true,
			trigger: { same_day_only: true, start_calendar_interval: [ { hour: 6, minute: 0 }, { hour: 9, minute: 0 } ] },
			steps: [ { id: "F", kind: "fetch", prompt: $prompt, tools: ["Read"], connector: false, timeout: 30 } ]
		},
		weekly: {
			trigger: { same_day_only: true, start_calendar_interval: [ { weekday: 3, hour: 7, minute: 0 } ] },
			steps: [ { id: "F", kind: "fetch", prompt: $prompt, tools: ["Read"], connector: false, timeout: 30 } ]
		},
		afternoon: {
			warm_up: { config_dirs: [ ($root + "/seat") ] },
			trigger: { same_day_only: true, judged_runs: "afternoon-*",
				start_calendar_interval: [ { hour: 16, minute: 0 }, { hour: 18, minute: 0 } ] },
			steps: [ { id: "C", kind: "commit_push" },
				{ id: "F", kind: "fetch", prompt: $prompt, tools: ["Read"], connector: false, timeout: 30 } ],
			brief: { instructions: [ $prompt ], send: { prompt: $prompt, model: "sonnet" } }
		}
	}
}' > "$cfg"
export DESK_CONFIG="$cfg"

at() { # YYYY-MM-DD HH:MM, local time -> epoch
	if [ -r /proc/stat ]; then date -d "$1 $2:00" +%s; else date -j -f '%Y-%m-%d %H:%M:%S' "$1 $2:00" +%s; fi
}
run_at() { DESK_NOW="$(at "$1" "$2")" "$DESK_RUN" "${3:-morning}" >> "$ROOT/runs.log" 2>&1; }
calls() { wc -l < "$CALLS" | tr -d ' '; }

# 2026-10-14 and -15 are a Wednesday and a Thursday: weekdays, so the
# morning pass's weekday default never skips its step.
echo "=== a login at 07:20, then the 08:00 slot: one run ==="
run_at 2026-10-14 07:20
assert_eq "the login run made its call" "1" "$(calls)"
assert_eq "it ran as that day's pass" "2026-10-14" "$(jq -r '.passes.morning.scheduled_date' "$DESK_STATUS_FILE")"
run_at 2026-10-14 08:00
assert_eq "the 08:00 slot was a no-op" "1" "$(calls)"
assert_eq "and said so" "1" "$(grep -c 'already ran today (scheduled 2026-10-14)' "$ROOT/runs.log")"

echo
echo "=== the next day's login runs again ==="
run_at 2026-10-15 09:05
assert_eq "a second call, for the new day" "2" "$(calls)"

echo
echo "=== a login before the day's first slot is the previous day's, already done ==="
run_at 2026-10-16 05:30
assert_eq "no call: the 15th already ran" "2" "$(calls)"
run_at 2026-10-16 06:00
assert_eq "the first slot runs the 16th" "3" "$(calls)"

echo
echo "=== same_day_only: a login before the day's first slot waits for it ==="
run_at 2026-10-14 09:30 morning-today
assert_eq "Wednesday's run" "4" "$(calls)"
run_at 2026-10-15 05:30 morning-today
assert_eq "Thursday 05:30 is Wednesday's last slot, so a no-op" "4" "$(calls)"
run_at 2026-10-15 06:00 morning-today
assert_eq "the 06:00 slot runs Thursday" "5" "$(calls)"

# 2026-10-14, -21 and -28 are Wednesdays.
echo
echo "=== the weekly pass at login: only on the Wednesday it missed, and once ==="
run_at 2026-10-14 09:30 weekly
assert_eq "a Wednesday login after the 07:00 slot runs it" "6" "$(calls)"
run_at 2026-10-14 13:00 weekly
assert_eq "a second login that Wednesday does not" "6" "$(calls)"
run_at 2026-10-22 08:00 weekly
assert_eq "a Thursday login after a missed Wednesday does not" "6" "$(calls)"
run_at 2026-10-28 06:30 weekly
assert_eq "a Wednesday login before 07:00 does not run last week's" "6" "$(calls)"
run_at 2026-10-28 07:00 weekly
assert_eq "and the 07:00 slot runs this week's" "7" "$(calls)"

iso_at() { # YYYY-MM-DD HH:MM, local time -> ISO 8601 with its offset
	if [ -r /proc/stat ]; then date -d "$1 $2:00" +%FT%T%:z; else date -j -f '%Y-%m-%d %H:%M:%S' "$1 $2:00" +%FT%T%z; fi
}
notes_commits() { git -C "$repo" rev-list --count HEAD; }

# 2026-10-17 is a Saturday.
echo
echo "=== trigger.judged_runs: a run judged by hand that day takes the slot ==="
runs="$DESK_RUNS_ROOT"
mkdir -p "$runs/afternoon-byhand-2026-10-17" "$ROOT/seat"
jq -n --arg end "$(iso_at 2026-10-17 11:00)" '{window_start: "x", window_end: $end, staged: []}' \
	> "$runs/afternoon-byhand-2026-10-17/judgement.json"
# Friday's brief still waiting, and one of another pass whose name shares
# the prefix.
for d in afternoon-2026-10-16 afternoon-x-2026-10-16; do
	mkdir -p "$runs/$d"
	echo '{}' > "$runs/$d/run.json"
	echo '{"unconfirmed_sends": 0}' > "$runs/$d/brief.pending"
done
printf 'Section B\n' >> "$repo/notes.md"
before_commits="$(notes_commits)"
run_at 2026-10-17 16:00 afternoon
assert_eq "the 16:00 slot calls no model, warm-up included" "7" "$(calls)"
assert_eq "but still commits the notes" "$((before_commits + 1))" "$(notes_commits)"
assert_eq "and says why" "1" "$(grep -c 'afternoon-byhand-2026-10-17 judged a run of 2026-10-17: commit step only' "$ROOT/runs.log")"
assert_eq "no brief of its own" "no" "$([ -e "$runs/afternoon-2026-10-17" ] && echo yes || echo no)"
assert_eq "Friday's waiting brief is retired, not kept for the next day" "no retired" \
	"$([ -e "$runs/afternoon-2026-10-16/brief.pending" ] && echo yes || echo no) $(jq -r 'if .retired then "retired" else "?" end' "$runs/afternoon-2026-10-16/brief.sent")"
assert_eq "another pass's waiting brief is left alone" "yes" "$([ -e "$runs/afternoon-x-2026-10-16/brief.pending" ] && echo yes || echo no)"
run_at 2026-10-17 18:00 afternoon
assert_eq "the 18:00 slot is a no-op" "7" "$(calls)"

# 2026-10-18 is a Sunday.
echo
echo "=== a run by hand still in progress takes the day's slots too ==="
mkdir -p "$runs/afternoon-byhand-2026-10-18"
jq -n --arg at "$(iso_at 2026-10-18 15:30)" '{notes_head: "x", started_at: $at}' > "$runs/afternoon-byhand-2026-10-18/run.json"
run_at 2026-10-18 16:00 afternoon
assert_eq "16:00 calls no model" "7" "$(calls)"
assert_eq "and says why" "1" "$(grep -c 'afternoon-byhand-2026-10-18 started a run of 2026-10-18, still in progress: commit step only' "$ROOT/runs.log")"
run_at 2026-10-18 18:00 afternoon
assert_eq "18:00 calls no model" "7" "$(calls)"

echo
echo "=== the next day, the unfinished run takes nothing, and the slot's own run never blocks itself ==="
run_at 2026-10-19 16:00 afternoon
assert_eq "Monday 16:00 runs (warm-up and fetch)" "9" "$(calls)"
assert_eq "and leaves its brief waiting" "yes" "$([ -e "$runs/afternoon-2026-10-19/brief.pending" ] && echo yes || echo no)"
waits() { grep -c 'no central_session in the config — afternoon-2026-10-19 waits' "$ROOT/runs.log"; }
waits_before="$(waits)"
run_at 2026-10-19 18:00 afternoon
assert_eq "18:00 tries the waiting brief again" "$((waits_before + 1))" "$(waits)"
assert_eq "its own run is not a run in progress" "0" "$(grep -c 'afternoon-2026-10-19 started a run' "$ROOT/runs.log")"

echo
echo "=== --rerun runs a taken date anyway ==="
DESK_NOW="$(at 2026-10-17 19:00)" "$DESK_RUN" afternoon --rerun >> "$ROOT/runs.log" 2>&1
assert_eq "warm-up and fetch" "11" "$(calls)"

echo
echo "=== a brief still waiting when a run by hand is done is retired, not sent the next day ==="
touch -t 202610191600 "$runs/afternoon-2026-10-19/run.json"
mkdir -p "$runs/afternoon-byhand-2026-10-19"
jq -n --arg end "$(iso_at 2026-10-19 20:00)" '{window_start: "x", window_end: $end, staged: []}' \
	> "$runs/afternoon-byhand-2026-10-19/judgement.json"
run_at 2026-10-20 16:00 afternoon
assert_eq "Tuesday runs" "13" "$(calls)"
assert_eq "Monday's brief is retired" "no 1" \
	"$([ -e "$runs/afternoon-2026-10-19/brief.pending" ] && echo yes || echo no) $(grep -c 'afternoon-2026-10-19 retired unsent (afternoon-byhand-2026-10-19 covered it)' "$ROOT/runs.log")"
assert_eq "Tuesday's own waits" "yes" "$([ -e "$runs/afternoon-2026-10-20/brief.pending" ] && echo yes || echo no)"

# 2026-11-04 is a Wednesday.
echo
echo "=== paused_until: commit step only until that date, --rerun overrides ==="
paused_cfg="$ROOT/config-paused.json"
jq '.passes.afternoon.paused_until = "2026-11-05"' "$cfg" > "$paused_cfg"
export DESK_CONFIG="$paused_cfg"
echo '{"unconfirmed_sends": 0}' > "$runs/afternoon-2026-10-20/brief.pending"
printf 'Section C\n' >> "$repo/notes.md"
before_commits="$(notes_commits)"
counted="$(jq -c '.passes.afternoon | [.last_ok_run, .last_done_run]' "$DESK_STATUS_FILE")"
waits() { grep -c 'no central_session in the config' "$ROOT/runs.log"; }
waits_before="$(waits)"
run_at 2026-11-04 16:00 afternoon
run_at 2026-11-04 18:00 afternoon
assert_eq "no model call, warm-up included" "13" "$(calls)"
assert_eq "the notes are still committed" "$((before_commits + 1))" "$(notes_commits)"
assert_eq "no brief prepared, and the waiting one not retried" "no 0" \
	"$([ -e "$runs/afternoon-2026-11-04" ] && echo yes || echo no) $(($(waits) - waits_before))"
assert_eq "a paused run is not counted as the last one" "$counted" \
	"$(jq -c '.passes.afternoon | [.last_ok_run, .last_done_run]' "$DESK_STATUS_FILE")"
DESK_NOW="$(at 2026-11-04 19:00)" "$DESK_RUN" afternoon --rerun >> "$ROOT/runs.log" 2>&1
assert_eq "--rerun runs the date whose slot only committed" "15 yes" \
	"$(calls) $([ -e "$runs/afternoon-2026-11-04/brief.pending" ] && echo yes || echo no)"
run_at 2026-11-05 16:00 afternoon
assert_eq "on the date itself it runs as usual" "17" "$(calls)"
jq '.passes.afternoon.paused_until = "2026-02-30"' "$cfg" > "$paused_cfg"
run_at 2026-11-06 16:00 afternoon
assert_eq "a value that is no date is refused" "2 17 1" \
	"$? $(calls) $(grep -c "paused_until must be a date, YYYY-MM-DD: got '2026-02-30'" "$ROOT/runs.log")"
export DESK_CONFIG="$cfg"

echo
echo "=== summary: $pass passed, $fail failed ==="
[ "$fail" -eq 0 ]
