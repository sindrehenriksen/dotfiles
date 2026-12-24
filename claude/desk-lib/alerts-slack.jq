# The desk surface's alerts from Slack (claude/desk-alerts): which reads to
# make, and what they say, as the tile contract's health
# (desk-surface/lib/tiles.mjs). Run before the first read and after each,
# with what has come back so far: `calls` are the reads still wanted, and
# `tile`, `state` and `log` what to keep once there are none, or once
# `final`.
#
# Input: {channels: [<id>], state, now, lookback_hours, workspace_url,
#         channel_pairs, thread_pairs, reactions_pairs: [{input, text}],
#         final}
#
# An alert is a top-level post whose first line says a monitor rule
# "fired (<resource>)", or that starts with :rotating_light: (an
# application's error alert). Everything else in the channels is counted by
# kind for the log and left out: a Slackbot copy of a mail, a broadcast
# (escalations tag the channel), a Service Health notice, anything else.
# An alert whose rule is an advisory (its name says "advisory", or the post
# says "Severity: sev4") is only counted, as one to read: it asks nobody to
# act, so it is never one left unmarked.
#
# Its status is the furthest reaction on it: :eyes: looking,
# :hammer_and_wrench: in progress, a check done; none, unmarked: nobody
# recorded a close, which says nothing of whether one is due. A "resolved"
# post that follows says the metric dropped, not that anyone checked, so it
# closes nothing; only the lookback takes an alert off. Who claimed it
# is whoever added that reaction, which only a reactions read names, so one
# is made when the reactions the channel read shows have changed. Its
# impact is the ops bot's read, the headline of the last thread reply that
# is an "Ops bot …:" finding, from a thread read made when the thread's
# size or latest reply has changed. What a read that did not come back
# would have said is kept from the last run.

include "slack-text" {"search": "./"};

def chan_args($c): {channel_id: $c, limit: 100, response_format: "detailed"};
def thread_args($c; $ts): {channel_id: $c, message_ts: $ts, limit: 100, response_format: "detailed"};
def react_args($c; $ts): {channel_id: $c, message_ts: $ts};
def result_of($pairs; $args): [$pairs[] | select(.input == $args)] | last;

def links: gsub("<(?<u>https?://[^|>]+)\\|(?<l>[^>]+)>"; "\(.l)") | gsub("<(?<u>https?://[^>]+)>"; "\(.u)");
def oneline($n): links | gsub("\\s+"; " ") | sub("^ "; "") | sub(" $"; "") | if length > $n then .[0:$n - 1] + "…" else . end;
def first_line: split("\n")[0] // "";

def kind:
	(.body | first_line) as $f
	| if ($f | test("^:[a-z0-9_+-]+:\\s+.*\\bfired \\(")) or ($f | test("^:rotating_light:")) then "alert"
	  elif .uid == "USLACKBOT" then "slackbot copy"
	  elif (.body | test("<!(channel|here)>")) then "broadcast"
	  elif (.body | test("Service Health"; "i")) then "service health"
	  else "other" end;

# A monitor rule's resource is often a subscription id, which says nothing
# on the tile.
def title: first_line | sub("^:[a-z0-9_+-]+:\\s*"; "") | gsub("\\*"; "")
	| sub("\\s*\\([0-9A-Fa-f]{8}(-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}\\)\\s*$"; "") | oneline(120);

def severity: (capture("(?i)severity\\W*sev\\s*(?<n>[0-9])") | .n | tonumber) // null;
def advisory: (.body | first_line | test("advisory"; "i")) or ((.body | severity) == 4);

def rank: . as $n | {check: 3, white_check_mark: 3, heavy_check_mark: 3, hammer_and_wrench: 2, eyes: 1} | .[$n] // 0;
def status_of($rank): ["unmarked", "looking", "in progress", "done"][$rank];

# A reactions read: [{name, users: [<name>]}], or null when it is not one.
def reactions_read:
	(try fromjson catch null) as $j
	| if ($j | type) == "object" and ($j.result | type) == "string" then
	    [$j.result | split("\n")[] | capture("^:(?<name>[^:\\s]+): × [0-9]+ — (?<who>.*)$")
	     | {name, users: [.who | scan("\\s*([^,]+?) \\([A-Z0-9]+\\)") | .[0]]}]
	  else null end;

# The ops bot's finding in a thread read: its headline, or null.
def impact_of($t):
	[$t.replies[] | .body | first_line | capture("Ops bot[^:\\n]*: (?<h>.+)$") | .h | sub("\\*\\s*$"; "") | oneline(160)] | last;

def epoch: split(".")[0] | tonumber;
def link($w; $c; $ts): if ($w // "") == "" then null else "\($w | sub("/+$"; ""))/archives/\($c)/p\($ts | sub("\\."; ""))" end;

. as $in
| ($in.state.items // {}) as $prev
| ($in.now - ($in.lookback_hours // 168) * 3600) as $from
| ($in.channel_pairs // []) as $cp
| ($in.thread_pairs // []) as $tp
| ($in.reactions_pairs // []) as $rp

# Each channel's read: its alert posts and how many advisories, or not ok
# when the read failed.
| [$in.channels[] as $c
   | (result_of($cp; chan_args($c)) | if . == null then null else (.text | blob) end) as $b
   | if $b == null or ($b.messages | test("^Channel: ") | not) then {channel: $c, ok: false}
     else ($b.messages | channel_msgs) as $r
     | [$r.msgs[] | select((.ts | epoch) >= $from and (.ts | epoch) <= $in.now + 60) | select(kind == "alert")] as $p
     | {channel: $c, ok: true, name: $r.name,
        kinds: ($r.msgs | map(select((.ts | epoch) >= $from) | kind) | group_by(.) | map({(.[0]): length}) | add // {}),
        posts: [$p[] | select(advisory | not)], advisories: ([$p[] | select(advisory)] | length)}
     end] as $reads

| [$reads[] | select(.ok) | .channel as $c | .posts[]
   | "\($c):\(.ts)" as $key
   | ($prev[$key] // {}) as $was
   | ([.reactions[] | .name | rank] | max // 0) as $rank
   | (.reactions | tojson) as $rsig
   | "\(.replies)|\(.latest)" as $tsig
   # Who claimed it: from a reactions read when they moved, else as before.
   | (if $rank == 0 then {claim: null, rsig: $rsig, want: false}
      elif $was.rsig == $rsig then {claim: $was.claim, rsig: $rsig, want: false}
      else (result_of($rp; react_args($c; .ts)) | if . == null then null else (.text | reactions_read) end) as $got
        | if $got != null then
            {claim: ([$got[] | select((.name | rank) == $rank) | .users[]] | unique | if length == 0 then null
                     elif length == 1 then .[0] else "\(.[0]) +\(length - 1)" end),
             rsig: $rsig, want: false}
          else {claim: ($was.claim // null), rsig: ($was.rsig // null), want: true} end
      end) as $cl
   | (if .replies == 0 then {impact: null, tsig: $tsig, want: false}
      elif $was.tsig == $tsig then {impact: $was.impact, tsig: $tsig, want: false}
      else (result_of($tp; thread_args($c; .ts)) | if . == null then null else (.text | blob) end) as $b
        | ($b | if . != null and (.messages | test("=== THREAD PARENT MESSAGE ===")) then .messages | thread_msgs else null end) as $t
        | if $t != null then {impact: impact_of($t), tsig: $tsig, want: false}
          else {impact: ($was.impact // null), tsig: ($was.tsig // null), want: true} end
      end) as $im
   | {key: $key, channel: $c, ts, title: (.body | title), status: status_of($rank),
      claim: $cl.claim, rsig: $cl.rsig, impact: $im.impact, tsig: $im.tsig,
      want_reactions: $cl.want, want_thread: $im.want}] as $alerts

# A channel whose read failed keeps its alerts and advisories from the last run.
| ([$reads[] | select(.ok | not) | .channel] as $failed
   | [$prev | to_entries[] | .value as $v | select(($failed | index($v.channel)) != null and ($v.ts | epoch) >= $from) | $v]) as $kept
| ([$reads[] | {(.channel): (if .ok then .advisories else ($in.state.advisories[.channel] // 0) end)}] | add // {}) as $adv

# The channels first: what else to read depends on them.
# A channel read that failed is asked for once more with them.
| ([$reads[] | select(.ok | not) | .channel | select(. as $c | [$cp[] | select(.input == chan_args($c))] | length < 2)
    | {tool: "channel", args: chan_args(.)}] as $again
   | [$in.channels[] | select(result_of($cp; chan_args(.)) == null) | {tool: "channel", args: chan_args(.)}]
   | if length > 0 then .
     else [$alerts[] | select(.want_reactions) | {tool: "reactions", args: react_args(.channel; .ts)}]
       + [$alerts[] | select(.want_thread) | {tool: "thread", args: thread_args(.channel; .ts)}]
       + $again end) as $more
| (if $in.final then [] else $more end) as $calls

| ($alerts + $kept | map(del(.want_reactions, .want_thread, .key)) | sort_by(.ts) | reverse) as $all
| [$all[] | select(.status != "done")] as $notdone
| ($notdone | length) as $open
| ([$adv[]] | add // 0) as $advisories
| ($in.lookback_hours // 168) as $lh
| {calls: $calls,
   tile: {version: 1, at: ($in.now | todate),
     health: {title: "alerts",
       # Reactions say who has an alert, not how the service is: no health word.
       status: null,
       summary: ("\($all | length) in the last \(if $lh % 24 == 0 then "\($lh / 24) days" else "\($lh) hours" end)"
         + ([$reads[] | select(.ok | not)] | length | if . > 0 then " · \(.) channel read(s) failed, shown as last read" else "" end)),
       url: (if ($in.workspace_url // "") == "" then null else "\($in.workspace_url | sub("/+$"; ""))/archives/\($in.channels[0])" end),
       # Not "open": a post without a check says only that nobody recorded a close.
       alerts: {open: $open, openLabel: "unmarked",
         oldestOpenAt: ($notdone | map(.ts | epoch) | min | if . == null then null else todate end),
         advisories: $advisories,
         # A count short of a channel is no all-clear.
         incomplete: ([$reads[] | select(.ok | not)] != []),
         # Those not done first, so a done one never hides one that is not.
         newest: ($notdone + [$all[] | select(.status == "done")]
           | map({at: (.ts | epoch | todate), title, claimedBy: .claim, status, impact, url: link($in.workspace_url; .channel; .ts)}))}}},
   state: {items: ($all | map({key: "\(.channel):\(.ts)", value: .}) | from_entries), advisories: $adv},
   log: {alerts: ($all | length), unmarked: $open, advisories: $advisories,
     skipped: ([$reads[] | select(.ok) | .kinds | del(.alert) | to_entries[]] | group_by(.key) | map({(.[0].key): (map(.value) | add)}) | add // {}),
     failed: {channels: ([$reads[] | select(.ok | not)] | length),
       reactions: ([$alerts[] | select(.want_reactions)] | length), threads: ([$alerts[] | select(.want_thread)] | length)}}}
