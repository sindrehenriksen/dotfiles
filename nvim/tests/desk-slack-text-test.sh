#!/usr/bin/env bash
# claude/desk-lib/slack-text.jq: the Slack connector's channel and thread
# reads, in both shapes it has rendered. The fixtures follow the structure
# of real reads (headers, quoting, the lines the connector adds under a
# message); every name, id and text in them is invented.
set -u

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LIB="$HERE/../../claude/desk-lib"

pass=0
fail=0
ok() { pass=$((pass + 1)); printf 'ok   - %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf 'FAIL - %s\n' "$1"; }
assert_eq() {
	local desc=$1 expected=$2 actual=$3
	if [ "$expected" = "$actual" ]; then ok "$desc"; else bad "$desc (expected [$expected], got [$actual])"; fi
}

# channel|thread <jq filter on the parsed read>, the read's text on stdin.
channel() { jq -Rrs -L "$LIB" "include \"slack-text\"; channel_msgs | $1" 2>&1; }
thread() { jq -Rrs -L "$LIB" "include \"slack-text\"; thread_msgs | $1" 2>&1; }

echo "=== a channel read, quoted ==="
NEW_CHANNEL="$(cat <<'EOF'
Channel: #ops-alerts (CALERTSAA)

=== Message from Alert Bot <bot@example.test> (UALERTBOT) at 2026-12-15 08:00:02 CET ===
Message TS: 1797318002.918199
> :large_yellow_circle: *api-health-prod* fired (api-prod)
> *Severity:* sev2
> Thread: 2 replies (latest: 2026-12-14 14:44:55 CET)
> Reactions: eyes (1), check (2)

=== Message from Slackbot (USLACKBOT) at 2026-12-14 15:40:54 CET ===
Message TS: 1797259254.196939
>
> Reactions: eyes (1)
> Files: Mail copy (ID: F0000000001, text/html, 25.0 KB)

=== Message from  (B0000000002) at 2026-12-14 07:11:30 CET ===
Message TS: 1797228690.000100
> > someone else's words, quoted
> and a reply under them
EOF
)"
assert_eq "every message is read" "3" "$(channel '.msgs | length' <<< "$NEW_CHANNEL")"
assert_eq "the channel's name" "#ops-alerts" "$(channel '.name' <<< "$NEW_CHANNEL")"
assert_eq "a message's text loses the connector's quoting and the lines it adds" \
	$':large_yellow_circle: *api-health-prod* fired (api-prod)\n*Severity:* sev2' "$(channel '.msgs[0].body' <<< "$NEW_CHANNEL")"
assert_eq "its thread's size and latest reply" "2|2026-12-14 14:44:55 CET" "$(channel '.msgs[0] | "\(.replies)|\(.latest)"' <<< "$NEW_CHANNEL")"
assert_eq "its reactions, by name and count" "eyes:1 check:2" "$(channel '[.msgs[0].reactions[] | "\(.name):\(.count)"] | join(" ")' <<< "$NEW_CHANNEL")"
assert_eq "its author and the author's id" "Alert Bot|UALERTBOT" "$(channel '.msgs[0] | "\(.author)|\(.uid)"' <<< "$NEW_CHANNEL")"
assert_eq "a files line under the reactions is taken off too" "|eyes" "$(channel '.msgs[1] | "\(.body)|\(.reactions[0].name)"' <<< "$NEW_CHANNEL")"
assert_eq "a quote in the message itself keeps its own level" \
	$'> someone else\'s words, quoted\nand a reply under them' "$(channel '.msgs[2].body' <<< "$NEW_CHANNEL")"
assert_eq "an author with no name is empty, its id kept" "|B0000000002" "$(channel '.msgs[2] | "\(.author)|\(.uid)"' <<< "$NEW_CHANNEL")"

echo
echo "=== a thread read, with the channel line ahead of the parent ==="
NEW_THREAD="$(cat <<'EOF'
Channel: Group DM (CGROUPDMXX)
Participants: Dev One (ID: UDEVONE01), Dev Two (ID: UDEVTWO02)

=== THREAD PARENT MESSAGE ===
From: Dev One <dev.one@example.test> (UDEVONE01)
Time: 2026-12-14 14:35:00 CET
Message TS: 1797255300.671569
> Is the importer paused?
> Thread: 2 replies (latest: 2026-12-14 14:44:55 CET)

=== THREAD REPLIES (2 of 2 replies) ===

--- Reply 1 of 2 ---
From: Dev Two <dev.two@example.test> (UDEVTWO02)
Time: 2026-12-14 14:36:01 CET
Message TS: 1797255361.525309
> Yes, until the retry flag is fixed.
> Reactions: check (1)

--- Reply 2 of 2 ---
From: Dev One <dev.one@example.test> (UDEVONE01)
Time: 2026-12-14 14:44:55 CET
Message TS: 1797255895.913159
> Thanks <@UDEVTWO02|Dev Two>
EOF
)"
assert_eq "the parent is read past the channel and participants lines" "Is the importer paused?|2" "$(thread '.parent | "\(.body)|\(.replies)"' <<< "$NEW_THREAD")"
assert_eq "every reply, unquoted" "Yes, until the retry flag is fixed.|Thanks @Dev Two" "$(thread '[.replies[].body] | join("|")' <<< "$NEW_THREAD")"
assert_eq "a reply's mention by id" "UDEVTWO02" "$(thread '.replies[1].mentions[0]' <<< "$NEW_THREAD")"
assert_eq "a reply's reactions" "check" "$(thread '.replies[0].reactions[0].name' <<< "$NEW_THREAD")"

echo
echo "=== the older shape: no channel line on a thread, nothing quoted ==="
OLD_THREAD="$(cat <<'EOF'
=== THREAD PARENT MESSAGE ===
From: Dev One <dev.one@example.test> (UDEVONE01)
Time: 2026-10-07 10:00:00 UTC
Message TS: 1700000000.000100
Rollout plan for the importer
Thread: 1 replies (latest: 2026-10-07 10:05:00 UTC)

=== THREAD REPLIES (1 total) ===

--- Reply 1 of 1 ---
From: Dev Two <dev.two@example.test> (UDEVTWO02)
Time: 2026-10-07 10:05:00 UTC
Message TS: 1700000300.000100
Looks good.
EOF
)"
assert_eq "parent and reply as before" "Rollout plan for the importer|1|Looks good." "$(thread '"\(.parent.body)|\(.parent.replies)|\(.replies[0].body)"' <<< "$OLD_THREAD")"
assert_eq "a thread read with no parent has none, so the read fails rather than passing as empty" "null" \
	"$(thread '.parent' <<< "Channel: #ops (CALERTSAA)")"

echo
echo "=== summary: $pass passed, $fail failed ==="
[ "$fail" -eq 0 ]
