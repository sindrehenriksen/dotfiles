# The Slack connector's read results as text, parsed by their headers: one
# reading for every desk caller of the connector's read tools (the follow
# pass, follow-slack.jq), so a change in how the connector renders is met
# once. Included with
# `include "slack-text" {"search": "./"};`.
#
# A read's result is JSON whose `messages` is the rendering (`blob`). A
# channel read renders "Channel: <name> (<id>)", then per message
# "=== Message from <who> at <time> ===", "Message TS: <ts>" and its text;
# a thread read the parent under "=== THREAD PARENT MESSAGE ===" and each
# reply under "--- Reply <n> of <total> ---", both as "From:", "Time:",
# "Message TS:" and the text. Under a message's text the connector adds its
# thread's size ("Thread: <n> replies (latest: <time>)"), its reactions
# ("Reactions: <name> (<count>), …", no names of who reacted) and its files
# ("Files: …"), in any order. The connector has rendered two shapes, both
# read here: in the newer, a thread read also starts with the "Channel:"
# line (and a DM's "Participants:" line), and every line of a message's
# text, those added ones included, is quoted with "> ".
#
# Text shaped like a header inside a message can at worst pass itself off as
# another message of the same untrusted kind.

def blob: (try fromjson catch null) | if type == "object" and (.messages | type) == "string" then . else null end;
def more: ((.pagination_info // "") | test("There are more "; "i"));

def mentions: gsub("<(?<s>[@#])[A-Z0-9]+\\|(?<n>[^<>]+)>"; "\(.s)\(.n)");
def who: sub(" <[^<>]*>"; "") | sub(" \\([A-Z0-9]+\\)\\s*$"; "");

# A message's text without the "> " the connector quotes it with, when every
# line carries it; one level only, so a quote in the message stays one.
def unquote:
	split("\n") as $ls
	| if any($ls[]; test("\\S")) and all($ls[]; test("^>") or (test("\\S") | not))
	  then $ls | map(sub("^> ?"; "")) | join("\n") else $ls | join("\n") end;

# A message's text without the lines the connector adds under it, and what
# they said: {b, replies, latest, reactions: [{name, count}]}.
def tail_meta:
	def go:
		if (.lines | length) == 0 then .
		else .lines[-1] as $l
		| if ($l | test("^\\s*$")) then .lines |= .[:-1] | go
		  elif ($l | test("^Thread: [0-9]+ repl(?:y|ies) \\(latest: [^)\\n]*\\)\\s*$")) then
		    ($l | capture("^Thread: (?<n>[0-9]+) repl(?:y|ies) \\(latest: (?<l>[^)\\n]*)\\)")) as $t
		    | .replies = ($t.n | tonumber) | .latest = $t.l | .lines |= .[:-1] | go
		  elif ($l | test("^Reactions: ")) then
		    .reactions = [$l | scan("([^\\s,()]+) \\(([0-9]+)\\)") | {name: .[0], count: (.[1] | tonumber)}]
		    | .lines |= .[:-1] | go
		  elif ($l | test("^Files: ")) then .lines |= .[:-1] | go
		  else . end
		end;
	{lines: (sub("\\s+$"; "") | split("\n")), replies: 0, latest: null, reactions: []}
	| go
	| {b: (.lines | join("\n") | sub("\\s+$"; "")), replies, latest, reactions};

def message($m): ($m.body | unquote | tail_meta) as $t
	| {ts: $m.ts, author: ($m.who | who),
	   uid: (($m.who | capture("\\((?<u>[A-Z0-9]+)\\)\\s*$") // {u: null}).u),
	   body: ($t.b | mentions), replies: $t.replies, latest: $t.latest, reactions: $t.reactions,
	   # The user ids the message mentions, as the connector writes a mention.
	   mentions: ([$t.b | scan("<@([A-Z0-9]+)[|>]") | .[0]] | unique)};

def channel_msgs:
	(capture("^Channel: (?<n>[^\\n]*?) \\([A-Z0-9]+\\)") // {n: null}) as $h
	| (split("\n=== Message from ") | .[1:]) as $chunks
	| reduce $chunks[] as $c ([];
		($c | capture("^(?<who>[^\\n]*) at [^\\n]*? ===[ \\t]*\\nMessage TS: (?<ts>[0-9]{10}\\.[0-9]{6})\\n?(?<body>[\\s\\S]*)$") // null) as $m
		| if $m != null then . + [$m]
		  elif length > 0 then .[-1].body += "\n=== Message from " + $c
		  else . end)
	| {name: $h.n, msgs: map(message(.))};

def thread_msgs:
	def one: capture("^From: (?<who>[^\\n]*)\\nTime: [^\\n]*\\nMessage TS: (?<ts>[0-9]{10}\\.[0-9]{6})\\n?(?<body>[\\s\\S]*)$") // null;
	split("\n=== THREAD REPLIES (") as $halves
	| ($halves[0] | if test("=== THREAD PARENT MESSAGE ===") then sub("^[\\s\\S]*?=== THREAD PARENT MESSAGE ===[ \\t]*\\n"; "") | one else null end) as $p
	| ([($halves[1:] | join("\n=== THREAD REPLIES (")) | splits("(^|\\n)--- Reply [0-9]+ of [0-9]+ ---[ \\t]*\\n")] | .[1:]
	   | reduce .[] as $c ([];
		($c | one) as $m
		| if $m != null then . + [$m] elif length > 0 then .[-1].body += "\n" + $c else . end)) as $r
	| {parent: (if $p != null then message($p) else null end), replies: ($r | map(message(.)))};
