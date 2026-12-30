#!/usr/bin/env bash
# Gives a compaction nobody wrote instructions for the handoff skill's own
# guidance, reminds the session afterwards to read its skills again, and on
# the user's next prompt points it at the kick-off its summary ends with.
#
#   pre   (PreCompact)  When the compaction has no instructions of its own,
#         prints the handoff skill's "Prompt 1" and "Prompt 2" sections with
#         a request to end the summary with a `## Suggested kick-off`
#         section. Claude Code uses a successful PreCompact hook's stdout as
#         compaction instructions (the hooks reference, "PreCompact output").
#         Keyed on the missing instructions rather than the `auto` trigger,
#         because an idle compaction does not reliably report as `auto`. A
#         `/compact` given a handoff prompt gets nothing added.
#         Nobody sends this kick-off: the session takes it up itself (see
#         `idle-prompt`). So it is asked for as the session's own note, about
#         "the owner", and Prompt 2's lead paragraph, which sets the user's
#         voice for a pair the user sends, is left out of what is printed.
#         It also asks for a `## Waiting on you` section: what is open for the
#         user (decisions, gos the user has yet to give, things to try or
#         review), one line each. Compaction clears the earlier conversation
#         from the screen, so this is where they see it again.
#         And a `## Gos in force` section before that one: each go the user
#         gave that is not yet used up or withdrawn, in their own words, with
#         what it covers and its condition. The kick-off is the session's own
#         note and grants nothing, so a go recorded only there would be
#         ambiguous.
#   post  (PostCompact) Takes the three sections out of `compact_summary` and
#         prints them as plain text. Claude Code shows that only as part of a
#         typed `/compact`'s own output: after an automatic or idle compaction
#         it is shown nowhere. The gos are shown so the user can correct what
#         the session believes is authorized. Prints nothing for a section the
#         summary lacks or leaves empty, or fills with a bare "none".
#   session-start  (SessionStart, matcher `compact`) Adds context that opens
#         with the reminder: read COMPACT_HANDOFF_FIRST_SKILL (default
#         `session`) before the next action, and load the others the session
#         had, named, when the work needs them. A reminder: nothing is
#         restored or enforced here. A skill loaded in the messages the
#         compaction kept as they were (see held_from) is still held and is
#         not named. Then where the full transcript is, and compact-state.sh's
#         block of current state read from disk (git worktrees, background
#         agents, and whatever COMPACT_STATE_COMMANDS adds), with the
#         stale_context block ahead of it for copies still held that are gone
#         from disk or superseded. Plain stdout is added as context for
#         SessionStart.
#
#   idle-prompt  (UserPromptSubmit) Two things, each at most once, and cut
#         together to what one hook may add (CONTEXT_LIMIT).
#         On the user's first prompt after a compaction: the same reminder
#         while the first skill has not been loaded since, then a pointer at
#         the summary's `## Suggested kick-off`, which is already in the
#         session's context, as its own note of standing work to take up
#         after answering the prompt. The section's text is not copied. It
#         keeps no state: a prompt is the first when the transcript shows,
#         since the last compaction, no earlier prompt from the user and no
#         earlier delivery (KICKOFF_MARK in a recorded hook output). A task
#         notification or another session's message is passed over, told by
#         how the prompt opens (see relayed) or by the `origin` of its
#         transcript record when that is already written.
#         On a prompt after the previous turn ended more than
#         COMPACT_HANDOFF_IDLE_HOURS ago (default 1; the time of the last
#         assistant record in the transcript's tail): the stale_context block,
#         for a session that sat idle and so keeps acting on old skill text.
#         Each change is named once (see stale_context).
#         The context added is not shown to the user, so a delivery also
#         returns a one-line `systemMessage`. Reads files only.
#         Exit 2 from a UserPromptSubmit hook blocks the user's prompt, so
#         this mode never exits 2: a failure is said in one line to the user
#         and the prompt goes ahead (see report). It keeps the name settings
#         files already call it by. An unknown mode does nothing and says so
#         the same way.
#
# For a subagent compacting (the hook input carries a non-empty `agent_id`,
# from Claude Code 2.1.323) there is no user to hand off to and the main
# session's state is not its own: `pre`, `post` and `idle-prompt` print
# nothing, and `session-start` prints a short note for a worker instead of the
# above, with no state block. Input without `agent_id` is treated as the main
# session's.
#
# For PreCompact and PostCompact Claude Code ignores `systemMessage`, so
# `post` prints text, not JSON.
# The guidance is read from the skill at run time, so it has one home; if its
# headings move, `pre` falls back to a short request and says so on stderr.
# COMPACT_HANDOFF_LAYERS, a colon-separated list of skill files (a leading
# `~/` expands), adds a workspace's handoff layer: every `##` section whose
# heading names Prompt 1 or Prompt 2 is appended after the base guidance. A
# listed file that is missing is skipped with a note on stderr.
set -u

SKILL="${COMPACT_HANDOFF_SKILL:-$HOME/dotfiles/agents/skills/handoff/SKILL.md}"
HEADING='## Suggested kick-off'
WAITING='## Waiting on you'
GOS='## Gos in force'
FIRST_SKILL="${COMPACT_HANDOFF_FIRST_SKILL:-session}"
# Closes the context `idle-prompt` adds after a compaction; finding it in a
# recorded hook output is how a later prompt knows the delivery was made.
KICKOFF_MARK='[compact-handoff: added once by a hook, on the first prompt after a compaction]'
# Claude Code caps the context one hook adds at 10,000 characters.
CONTEXT_LIMIT=9000

# True when the hook input ($1) can be read: jq is there and the input is a
# JSON object. Otherwise says so on stderr, for report() to pass on.
readable_input() {
    if ! command -v jq >/dev/null 2>&1; then
        echo "compact-handoff: jq not found, so nothing was checked after a compaction" >&2
        return 1
    fi
    jq -e 'type == "object"' <<<"$1" >/dev/null 2>&1 && return 0
    echo "compact-handoff: could not read the hook input, so nothing was checked after a compaction" >&2
    return 1
}

# True when the hook input ($1) comes from a subagent compacting.
is_worker() {
    [ -n "$(jq -r '.agent_id // ""' <<<"$1" 2>/dev/null)" ]
}

pre() {
    local input instructions guidance
    input=$(cat)
    is_worker "$input" && exit 0
    instructions=$(jq -r '.custom_instructions // ""' <<<"$input" 2>/dev/null)
    [ -n "${instructions//[[:space:]]/}" ] && exit 0

    # Prompt 2 without its lead paragraph, the lines between its heading and
    # its first bullet.
    guidance=$(awk '
        /^## Prompt 1/ { on = 1 }
        /^## Delivering/ { on = 0 }
        /^## Prompt 2/ { lead = 1; if (on) { print; print "" } next }
        lead && /^- / { lead = 0 }
        on && !lead' "$SKILL" 2>/dev/null)
    if [ -z "$guidance" ]; then
        echo "compact-handoff: no Prompt 1/2 sections found in $SKILL" >&2
        guidance="Keep what the next turn needs: in-flight work, settled decisions with their reasons, open decisions, and every instruction the user gave with its scope. Drop finished threads."
    fi

    local layer layers extra
    IFS=: read -ra layers <<<"${COMPACT_HANDOFF_LAYERS:-}"
    for layer in ${layers[@]+"${layers[@]}"}; do
        [ -n "$layer" ] || continue
        layer=${layer/#\~\//$HOME/}
        if [ ! -r "$layer" ]; then
            echo "compact-handoff: layer $layer not found, skipped" >&2
            continue
        fi
        extra=$(awk '/^## /{on = /Prompt [12]/} on' "$layer")
        [ -n "$extra" ] && guidance+=$'\n\nA workspace layer on top of the above:\n\n'"$extra"
    done

    cat <<EOF
Write this summary per Prompt 1 below. It ends with three sections, in this order, each headed exactly as shown:
\`$GOS\`: each go the user gave that is not yet used up or withdrawn, quoted in their own words, with what it covers and its condition, which the next session re-checks before acting. Carry forward any from an earlier summary in the transcript. Empty if there are none.
\`$WAITING\`: what the user must do or decide (open decisions, gos the user has yet to give, things for them to try or review), one line each, or empty if nothing is. The earlier conversation is cleared from their screen, so this is where they see it again.
\`$HEADING\`: this session's own note to itself of the work that stands, in plain text, which it takes up on the user's next prompt. Nobody sends it, so it is not a message from the user and not in their voice: it says "the owner" for them, never "I", "me" or "my". What is open, what to do next and what waits on the owner, a line each; Prompt 2 below lists what else a kick-off carries. It restates standing work and grants nothing: no go, no approval. It points at the gos and waiting items rather than restating them, and says nothing about loading or re-reading skills, which the session is reminded of separately.

$guidance

Prompt 2 above is written for a kick-off the user sends; this one nobody sends. Where it quotes the user in the first person, speaks of a prompt the user reads, or asks what the next session may do without asking, the \`$HEADING\` section rephrases that about "the owner" and records it as something waiting on them, never as a permission.
EOF
}

# Prints the body of the section headed $1: it runs to the next heading of its
# level or above, blank lines at either end trimmed. Reads the summary on stdin.
section() {
    awk -v h="$1" '
        index($0, h) == 1 { on = 1; next }
        on && /^#{1,2} / { exit }
        on && (n || $0 !~ /^[[:space:]]*$/) { buf[++n] = $0 }
        END {
            while (n > 0 && buf[n] ~ /^[[:space:]]*$/) n--
            for (i = 1; i <= n; i++) print buf[i]
        }'
}

# True for an empty section body, or one that only says there is nothing.
blank() {
    local t=${1//[[:space:]]/}
    t=$(tr '[:upper:]' '[:lower:]' <<<"$t")
    case "$t" in "" | none | none. | n/a | -) return 0 ;; esac
    return 1
}

post() {
    local input summary kickoff waiting gos out=""
    input=$(cat)
    # PostCompact drops a systemMessage, so a failure goes on stderr, with an
    # exit that is a non-blocking error.
    readable_input "$input" 2>/dev/null || {
        echo "compact-handoff: could not read the PostCompact input, so the gos, waiting items and kick-off were not shown" >&2
        exit 1
    }
    is_worker "$input" && exit 0
    summary=$(jq -r '.compact_summary // ""' <<<"$input" 2>/dev/null)
    # The compactor closes its summary with `</summary>`. Cut at the last one,
    # since the kick-off itself may mention the tag.
    summary=${summary%</summary>*}
    kickoff=$(section "$HEADING" <<<"$summary")
    waiting=$(section "$WAITING" <<<"$summary")
    gos=$(section "$GOS" <<<"$summary")
    blank "$gos" || out+=$'──── Gos in force ────\n\n'"$gos"$'\n\n'
    blank "$waiting" || out+=$'──── Waiting on you ────\n\n'"$waiting"$'\n\n'
    blank "$kickoff" || out+=$'──── Suggested kick-off (the session takes it up on your next prompt) ────\n\n'"$kickoff"$'\n'
    [ -z "$out" ] && exit 0

    # Claude Code trims the output and puts its first line on the hook's own
    # status line. A zero-width space survives the trim, so it takes that
    # place and the first rule opens a line of its own.
    printf '\xe2\x80\x8b\n%s' "$out"
}

# What counts as an instruction file: one a session acts under, so an old
# copy of it in context misleads. Each alternative matches the end of a path:
# AGENTS.md, CLAUDE.md, SKILL.md, principles.md and interface-principles.md
# anywhere, any file in a skill's directory, under `.claude/rules/` or under
# `.agents/`, and `*.instructions.md`. Used on raw transcript lines as well as on paths, so a
# path segment is written `[^"]`, never `.`.
INSTRUCTION_FILES='/(AGENTS|CLAUDE|SKILL|(interface-)?principles)\.md|/skills/[^/"]+/[^"]+|/\.claude/rules/[^"]+|/\.agents/[^"]+|\.instructions\.md'

# What a transcript shows the session loaded or read, one per line:
#   S, name, load time, directory   a skill. The time is epoch seconds, 0 when
#       unknown; the directory is where it was loaded from, empty when the
#       transcript does not say. A load is a Skill tool call, a slash command,
#       or the text Claude Code adds for either, which opens by naming the
#       skill's directory; the latest load of a name gives its time. The list
#       of restored skills a compaction records fills in a directory and marks
#       bundled skills, and gives no time. Plugin (`a:b`) and bundled skills
#       are left out.
#   F, path, time   an instruction file ($files) and when the session last saw
#       its content: the latest result of a Read, Edit or Write on it. The
#       result's time, not the call's, since an Edit lands after its call.
#   R, path, time   a SKILL.md the session last read whole: a Read from its
#       first line to its last, the only file access that loads a skill.
read -r -d '' SEEN_JQ <<'JQ'
def basedir: if startswith("Base directory for this skill: ")
    then split("\n")[0] | ltrimstr("Base directory for this skill: ") else "" end;
def later($t): if $t > (.t // 0) then .t = $t else . end;
reduce (inputs | fromjson? | select(type == "object" and .timestamp != null) | . as $e
    | ((.timestamp | sub("\\.[0-9]+Z$"; "Z") | try fromdateiso8601 catch 0)) as $t
    | if .type == "assistant" then
        .message.content[]? | select(.type == "tool_use" and .name == "Skill")
        | {k: "use", t: $t, name: (.input.skill // ""), id: (.id // "")}
      elif .type == "user" then
        ((.message.content | if type == "string" then . else (.[]? | select(.type == "text") | .text) end)
         | if startswith("Base directory for this skill: ") then {k: "dir", t: $t, dir: basedir, id: ($e.sourceToolUseID // "")}
           elif test("^\\s*<command-name>/[^<]+</command-name>") then {k: "use", t: $t, name: capture("<command-name>/(?<n>[^<]+)</command-name>").n, id: ""}
           else empty end),
        (.toolUseResult | select(type == "object") | (.filePath // .file.filePath?)
         | select(type == "string" and test("(" + $files + ")$")) | {k: "file", t: $t, path: .}),
        (.toolUseResult | select(type == "object") | .file | select(type == "object" and (.startLine // 1) == 1
             and (.numLines // 0) >= (.totalLines // 0))
         | .filePath | select(type == "string" and test("/SKILL\\.md$")) | {k: "read", t: $t, path: .})
      elif .type == "attachment" and .attachment.type == "invoked_skills" then
        .attachment.skills[]? | {k: "restored", name: (.name // ""), dir: ((.content // "") | basedir), bundled: ((.path // "") | startswith("bundled:"))}
      else empty end) as $ev ({ids: {}, s: {}, f: {}};
    if $ev.k == "use" then
        (if $ev.id != "" then .ids[$ev.id] = $ev.name else . end) | .s[$ev.name] |= later($ev.t)
    elif $ev.k == "dir" then
        (.ids[$ev.id] // ($ev.dir | sub("/+$"; "") | split("/") | last)) as $n
        | .s[$n] |= (later($ev.t) | .dir = $ev.dir)
    elif $ev.k == "file" then
        .f[$ev.path] |= later($ev.t)
    elif $ev.k == "read" then
        .r[$ev.path] |= later($ev.t)
    else
        .s[$ev.name] |= ((if $ev.dir != "" and .dir == null then .dir = $ev.dir else . end)
            | if $ev.bundled then .bundled = true else . end)
    end)
| (.s | to_entries[]
   | select((.key | test("^[A-Za-z0-9._-]+$")) and (.key | test("^\\.+$") | not) and (.value.bundled | not)
       and ((.value.dir // "") | test("/bundled-skills/|/plugins/") | not))
   | ["S", .key, (.value.t // 0), (.value.dir // "")]),
  (.f | to_entries[] | ["F", .key, .value.t]),
  (.r // {} | to_entries[] | ["R", .key, .value.t])
| @tsv
JQ

file_mtime() { stat -L -c %Y "$1" 2>/dev/null || stat -L -f %m "$1" 2>/dev/null; }
tilde() { local p=$1; [[ $p == "$HOME"/* ]] && p="~${p#"$HOME"}"; printf '%s' "$p"; }
# The path of an existing file with symlinks resolved, so one file reached by
# two paths compares equal.
real_path() {
    realpath "$1" 2>/dev/null || (cd -P "$(dirname "$1")" 2>/dev/null && printf '%s/%s\n' "$(pwd)" "$(basename "$1")")
}
# Prints the paths on stdin indented, every one of them: a path alone in its
# directory in full, several in one directory on one line, as
# `<directory>/: <name>, <name>`.
by_directory() {
    awk '{
            d = $0; sub(/\/[^\/]*$/, "", d); f = substr($0, length(d) + 2)
            if (!(d in names)) { order[++n] = d; names[d] = f } else { names[d] = names[d] ", " f; many[d] = 1 }
        }
        END { for (i = 1; i <= n; i++) { d = order[i]; print "    " d (d in many ? "/: " : "/") names[d] } }'
}

# The transcript lines that match the regex $1, with the options after it
# (`-b`, `-m 1`) and then the file to read, `-` for stdin. rg where there is
# one: grep takes seconds over a transcript of a few hundred megabytes. Both
# read it as text, since a NUL byte anywhere in it otherwise turns the output
# into a bare "binary file matches".
search() {
    local p=$1
    shift
    if command -v rg >/dev/null 2>&1; then rg --no-config -a -N -e "$p" "$@"; else grep -a -E -e "$p" "$@"; fi 2>/dev/null
}

# Passes through the lines on stdin that match $1.
lines_matching() { search "$1" -; }

# SEEN_JQ's lines for the transcript lines on stdin. Only the lines that can
# hold a load or a read reach jq.
seen() {
    lines_matching '"name": ?"Skill"|Base directory for this skill: |<command-name>/|invoked_skills|"filePath": ?"[^"]*('"$INSTRUCTION_FILES"')"' |
        jq -n -R -r --arg files "$INSTRUCTION_FILES" "$SEEN_JQ" 2>/dev/null
}

# The transcript's ($1) last compaction boundary, as `<byte offset of its
# line>:<the record>`, empty when it has none. Text quoted inside a record is
# escaped there, so only a real boundary matches.
last_boundary() {
    local p='"subtype": ?"compact_boundary"'
    search "$p" -b "$1" | tail -1
}

# The byte offset in the transcript ($1) where what the session still holds
# begins. A compaction keeps the last messages before it as they were: a few
# records after an idle one, a day's work when the summary was computed ahead
# and the compaction came mid-turn. They are recorded before the boundary and
# not again after it, and the boundary record ($2, at offset $3) names the
# first of them. Fails when it names none or that record is not found before
# the boundary: what was kept is then unknown.
held_from() {
    local head p at
    head=$(jq -r '.compactMetadata.preservedSegment.headUuid // ""' <<<"$2" 2>/dev/null)
    [[ $head =~ ^[A-Za-z0-9-]+$ ]] || return 1
    p='"uuid": ?"'"$head"'"'
    at=$(search "$p" -b -m 1 "$1" | head -1 | cut -d: -f1)
    [ -n "$at" ] && [ "$at" -lt "$3" ] && echo "$at"
}

# The transcript ($1) from byte offset $2 on, or all of it without one.
since() {
    if [ -n "${2:-}" ]; then tail -c +"$(($2 + 1))" "$1"; else cat "$1"; fi
}

# True when the transcript's ($1) latest compaction left the session a list of
# the skills it had used and none of their text: the `invoked_skills` record
# names skills and every `content` is empty. That is what a mod listing them
# leaves (claude/mods/stale-skills); Claude Code on its own restores each
# skill's text as it was when loaded, cut short. False when it cannot tell.
skills_listed() {
    lines_matching '"type": ?"invoked_skills"' <"$1" |
        jq -R -c 'fromjson? | select(type == "object" and .type == "attachment" and .attachment.type? == "invoked_skills")' 2>/dev/null | tail -1 |
        jq -e '.attachment.skills | length > 0 and all(.[]; (.content // "") == "")' >/dev/null 2>&1
}

# Where Claude Code loads skills from, one directory per line: the config
# dir's `skills/`, and `.claude/skills/` in the cwd ($1) and its parents up to
# the repo root.
skill_dirs() {
    local d root parent
    echo "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills"
    d=$(cd -P "$1" 2>/dev/null && pwd) || return 0
    root=$(git -C "$d" rev-parse --show-toplevel 2>/dev/null)
    while :; do
        echo "$d/.claude/skills"
        [ -n "$root" ] && [ "$d" != "$root" ] || break
        parent=$(dirname "$d")
        [ "$parent" != "$d" ] || break
        d=$parent
    done
}

# The skills among `seen` lines on stdin that have a SKILL.md now, as
# `name<TAB>path`, looked for as stale_context does. $1 is the cwd.
loaded_skills() {
    local kind a b c d dirs=()
    while IFS= read -r d; do dirs+=("$d"); done < <(skill_dirs "$1")
    while IFS=$'\t' read -r kind a b c; do
        [ "$kind" = S ] || continue
        for d in ${c:+"$c"} "${dirs[@]/%//$a}"; do
            [ -f "$d/SKILL.md" ] && { printf '%s\t%s\n' "$a" "$(tilde "$d/SKILL.md")"; break; }
        done
    done
}

# The `name<TAB>path` lines on stdin, with the first skill added when it is
# not among them and has a SKILL.md where skills load from for the cwd ($1):
# a session the user types to reads it after a compaction whether or not it
# had. A third field marks it as never loaded, so nothing is said of its text.
with_first_skill() {
    local lines d
    lines=$(cat)
    if ! awk -F'\t' -v n="$FIRST_SKILL" '$1 == n { found = 1 } END { exit !found }' <<<"$lines"; then
        while IFS= read -r d; do
            [ -f "$d/$FIRST_SKILL/SKILL.md" ] && { printf '%s\t%s\tnew\n' "$FIRST_SKILL" "$(tilde "$d/$FIRST_SKILL/SKILL.md")"; break; }
        done < <(skill_dirs "$1")
    fi
    [ -n "$lines" ] && printf '%s\n' "$lines"
    return 0
}

# The lines of $3 (`name<TAB>path`) for the skills the transcript ($1) does
# not show loaded from byte offset $2 on: by name (a Skill tool call, a slash
# command), or by a whole Read of the very file at that path, symlinks
# followed. An Edit or Write, a Read of part of it, or of another checkout's
# copy of the skill, loads nothing.
not_loaded_since() {
    local after names reads="" kind a b c name path p
    after=$(since "$1" "$2" | seen)
    names=$(awk -F'\t' '$1 == "S" && $3 > 0 { print $2 }' <<<"$after")
    while IFS=$'\t' read -r kind a b; do
        [ "$kind" = R ] && [ -e "$a" ] && reads+="$(real_path "$a")"$'\n'
    done <<<"$after"
    while IFS=$'\t' read -r name path c; do
        [ -n "$name" ] || continue
        grep -qxF -e "$name" <<<"$names" && continue
        p=${path/#\~\//$HOME/}
        [ -n "$reads" ] && [ -e "$p" ] && grep -qxF -e "$(real_path "$p")" <<<"$reads" && continue
        printf '%s\t%s%s\n' "$name" "$path" "${c:+$'\t'$c}"
    done <<<"$3"
}

# The reload reminder, on one line: what to read, then why. $1 is `name<TAB>
# path` lines of the skills whose text is no longer held, $2 what happened and
# $3 what the first skill is read ahead of. $4 is 1 when the compaction
# restored no skill text (see skills_listed), 0 when it did, and empty to
# leave out what it did to their text; $5 is 1 when the messages it kept are
# known, so that nothing loaded in them is among $1. That part is about the
# skills the session had loaded: of a first skill it never loaded (see
# with_first_skill) nothing was dropped. Prints nothing when there are no
# skills to name.
reload_reminder() {
    local first others which="the skills named here"
    first=$(awk -F'\t' -v n="$FIRST_SKILL" '$1 == n { print $2; exit }' <<<"$1")
    if awk -F'\t' -v n="$FIRST_SKILL" '$1 == n && $3 == "new" { found = 1 } END { exit !found }' <<<"$1"; then which="the others named here"; fi
    others=$(awk -F'\t' -v n="$FIRST_SKILL" '$1 != n && $1 != "" { printf "%s`%s`", (c++ ? ", " : ""), $1 }' <<<"$1")
    [ -n "$first$others" ] || return 0
    if [ -n "$first" ]; then
        printf 'Read `%s` (%s) before %s: %s.' "$FIRST_SKILL" "$first" "$3" "$2"
        [ -n "$others" ] && printf ' Load the others it had when the work needs them, not all now: %s.' "$others"
    else
        printf 'Load the skills this session had when the work needs them, not all now: %s. That is because %s.' "$others" "$2"
    fi
    if [ -z "${4:-}" ] || { [ "$which" != "the skills named here" ] && [ -z "$others" ]; }; then
        echo
        return 0
    fi
    if [ "$4" -eq 1 ]; then
        printf ' The compaction dropped the text of %s: a skill named in the summary or in a list of skills used is a name, not its text.' "$which"
    else
        printf ' The compaction did not carry over the text of %s: what was restored, if anything, is a copy from when each was loaded, cut short.' "$which"
    fi
    [ "$5" -eq 1 ] || printf ' One loaded in the last messages before the compaction is the exception, since those are kept as they were, and which they were could not be read from the transcript.'
    echo
}

# Opens the stale_context block; finding it in a recorded hook output dates
# the last time the session was told.
STALE_LEAD='Of the skills and instruction files this session loaded or read, checked against the disk now:'

# The mtime of the nearest directory at or above $1 that still exists: no
# earlier than the time $1 was deleted.
deleted_by() {
    local d=$1
    while [ ! -d "$d" ] && [ "$d" != / ]; do d=$(dirname "$d"); done
    file_mtime "$d"
}

# Names what the transcript ($1) shows the session loaded or read that the
# disk no longer matches: skills, and instruction files (INSTRUCTION_FILES),
# that are gone or were modified after the session last saw them. A skill is
# seen at its load or at a later Read of its SKILL.md, a file at its last
# Read, Edit or Write. A skill is looked for where it was loaded from, then
# in skill_dirs for the cwd ($2), symlinks followed. Only a skill the
# transcript shows loaded from a directory is called gone, so a built-in
# command or a skill with no file is never reported.
# With a byte offset ($3) only the transcript from there on counts: after a
# compaction that restored no text, what was loaded ahead of the messages it
# kept is not held.
# Each change is named once: one no later than the last block a hook output
# in that stretch records is left out, as is a deletion that block could have
# named. Prints nothing when there is nothing new to say.
stale_context() {
    local transcript=$1 cwd=$2 offset=${3:-} seen told kind a b c d f m dirs=()
    local gone="" gone_dirs="" gone_files="" entries="" changed="" changed_files=""
    [ -f "$transcript" ] && [ -r "$transcript" ] || return 0
    seen=$(since "$transcript" "$offset" | seen)
    [ -n "$seen" ] || return 0
    told=$(since "$transcript" "$offset" | lines_matching '"hookEvent": ?"(UserPromptSubmit|SessionStart)"' |
        jq -R -r --arg lead "$STALE_LEAD" 'fromjson? | select(type == "object" and .type == "attachment" and .timestamp != null)
            | select(.attachment | tojson | contains($lead))
            | .timestamp | sub("\\.[0-9]+Z$"; "Z") | try fromdateiso8601 catch empty' 2>/dev/null | sort -n | tail -1)
    told=${told:-0}

    while IFS= read -r d; do dirs+=("$d"); done < <(skill_dirs "$cwd")

    # One line per file still on disk, keyed by its resolved path: when it was
    # seen, and the skill's name or `-` for a plain file. Skills come first.
    while IFS=$'\t' read -r kind a b c; do
        [ "$kind" = R ] && continue
        if [ "$kind" = S ]; then
            f=""
            for d in ${c:+"$c"} "${dirs[@]/%//$a}"; do
                [ -f "$d/SKILL.md" ] && { f="$d/SKILL.md"; break; }
            done
            if [ -n "$f" ]; then
                entries+="$(real_path "$f")"$'\t'"$b"$'\t'"$a"$'\t'"$f"$'\n'
            elif [ -n "$c" ]; then
                # Kept even when already told, so its files are not named.
                gone_dirs+="${c%/}/"$'\n'
                m=$(deleted_by "$c") && [ "${m:-0}" -le "$told" ] && continue
                gone+="${gone:+, }$a"
            fi
        elif [ -e "$a" ]; then
            entries+="$(real_path "$a")"$'\t'"$b"$'\t-\t'"$a"$'\n'
        else
            # A file of a skill already named as gone is not named again.
            while IFS= read -r d; do
                [ -n "$d" ] && [[ $a == "$d"* ]] && continue 2
            done <<<"$gone_dirs"
            m=$(deleted_by "$a") && [ "${m:-0}" -le "$told" ] && continue
            gone_files+="$(tilde "$a")"$'\n'
        fi
    done <<<"$seen"

    # Per file the latest time it was seen under any path, as a skill if it
    # was loaded as one.
    while IFS=$'\t' read -r f b a c; do
        [ -n "$f" ] && [ "$b" -gt 0 ] && m=$(file_mtime "$f") && [ "${m:-0}" -gt "$b" ] && [ "$m" -gt "$told" ] || continue
        if [ "$a" = - ]; then changed_files+="$(tilde "$c")"$'\n'; else changed+="    $a  $(tilde "$c")"$'\n'; fi
    done < <(printf '%s' "$entries" | awk -F'\t' '
        !($1 in t) { order[++n] = $1; t[$1] = $2; name[$1] = $3; shown[$1] = $4; next }
        { if ($2 > t[$1]) t[$1] = $2; if (name[$1] == "-" && $3 != "-") { name[$1] = $3; shown[$1] = $4 } }
        END { for (i = 1; i <= n; i++) { k = order[i]; printf "%s\t%s\t%s\t%s\n", k, t[k], name[k], shown[k] } }')

    [ -n "$gone$gone_files$changed$changed_files" ] || return 0
    echo "$STALE_LEAD"
    [ -n "$gone" ] && echo "  skill no longer exists, so it no longer applies: $gone"
    [ -n "$gone_files" ] && { echo "  file no longer exists, so what was read of it no longer applies:"; printf '%s' "$gone_files" | by_directory; }
    [ -n "$changed" ] && printf '  skill changed on disk since it was loaded. The copy held is superseded by the file: read the file again before the next work under it, and go by that reading where the two differ:\n%s' "$changed"
    [ -n "$changed_files" ] && { echo "  file changed on disk since it was last read. The copy held is superseded: read it again before relying on it:"; printf '%s' "$changed_files" | by_directory; }
    echo "Each of these is named once, not again on later prompts."
    echo
}

session_start() {
    local input transcript cwd skills="" need lead hit at held="" listed=0
    input=$(cat)
    # Unreadable input still gets the note below, without a transcript.
    readable_input "$input" || input='{}'
    if is_worker "$input"; then
        echo "Your context was just compacted: what is above is a summary, not the conversation itself. Your brief and any file text restored are copies from before; re-read from disk what the work in hand still rests on (the plan, the files you are changing), and check \`git status\` in your checkout before continuing. If the summary leaves you unsure what was asked or agreed, ask the agent that started you rather than guess."
        return
    fi
    transcript=$(jq -r '.transcript_path // ""' <<<"$input" 2>/dev/null)
    cwd=$(jq -r '.cwd // ""' <<<"$input" 2>/dev/null)
    if [ -f "$transcript" ] && [ -r "$transcript" ]; then
        skills=$(seen <"$transcript" | loaded_skills "$cwd" | with_first_skill "$cwd")
        skills_listed "$transcript" && listed=1
        # The last boundary is this compaction's only if it was written just
        # now: one from an earlier compaction says nothing of what this one
        # kept.
        hit=$(last_boundary "$transcript")
        at=$(jq -r '.timestamp // "" | sub("\\.[0-9]+Z$"; "Z") | try fromdateiso8601 catch 0' <<<"${hit#*:}" 2>/dev/null)
        case $at in '' | *[!0-9]*) at=0 ;; esac
        [ $(($(date +%s) - at)) -lt 600 ] && held=$(held_from "$transcript" "${hit#*:}" "${hit%%:*}")
    elif [ -n "$transcript" ]; then
        echo "compact-handoff: could not read the transcript, so the reload reminder names no skills" >&2
    fi
    need=$skills
    [ -n "$held" ] && need=$(not_loaded_since "$transcript" "$held" "$skills")
    lead=$(reload_reminder "$need" "this session was just compacted" "your next action" "$listed" "$([ -n "$held" ] && echo 1 || echo 0)")
    if [ -n "$lead" ]; then
        printf '%s\n\n%s' "$lead" "The conversation above is a summary of this session, not the conversation itself."
    else
        printf '%s' "This session was just compacted: the conversation above is a summary of it, not the conversation itself."
    fi
    [ -n "$transcript" ] && printf ' %s' "For a specific the summary lacks, the full pre-compaction conversation is in its transcript, $transcript; search it with rg or jq rather than guess, and do not read the whole file into context."
    echo
    echo
    # With no text restored, an old copy is held only of what the kept
    # messages loaded.
    if [ "$listed" -eq 0 ]; then
        stale_context "$transcript" "$cwd"
    elif [ -n "$held" ]; then
        stale_context "$transcript" "$cwd" "$held"
    fi
    "$(dirname "${BASH_SOURCE[0]}")/compact-state.sh" <<<"$input"
}

# True when a prompt's text ($1) opens as a relayed one does: with a task
# notification's tag, or with another session's or an agent's message, which
# Claude Code introduces by a line of its own ahead of the tag.
relayed() {
    local re='^[[:space:]]*(Another Claude session sent a message:[[:space:]]*)?<(task-notification|cross-session-message|agent-message|teammate-message|system-reminder)[[:space:]>]'
    [[ $1 =~ $re ]]
}

# What the transcript lines on stdin, those since the last compaction, show
# about the prompt being submitted. The first line is not the transcript's but
# `{prompt, pid}`: the prompt's text and `prompt_id`, passed on stdin since a
# long prompt is over what one argument may hold.
#   delivered  a line of a hook output there is $mark, alone: another hook
#       quoting a message that carries it does not count. An output that is
#       itself JSON is read for its strings too.
#   earlier    how many prompts from the user came before this one
#   relayed    this prompt's own record is there and is not from the user
#   summary, at  the compaction summary's text and when it was written, which
#       is hours ahead of the compaction when the summary was computed ahead
read -r -d '' FIRST_PROMPT_JQ <<'JQ'
def text: .message.content | if type == "string" then . else ([.[]? | select(.type == "text") | .text] | join("\n")) end;
(input | fromjson) as $q
| reduce (inputs | fromjson? | select(type == "object")) as $e
    ({delivered: false, earlier: 0, relayed: false, summary: null, at: null};
    if $e.type == "attachment" and $e.attachment.hookEvent == "UserPromptSubmit" then
        if any($e.attachment | .. | strings | (., (fromjson? | .. | strings)) | split("\n")[]; . == $mark)
        then .delivered = true else . end
    elif $e.type != "user" then .
    elif $e.isCompactSummary == true then
        if .summary == null then .summary = ($e | text) | .at = $e.timestamp else . end
    elif ($e.origin | type) != "object" then .
    elif ($q.pid != "" and $e.promptId == $q.pid) or ($q.pid == "" and ($e | text) == $q.prompt) then
        if $e.origin.kind != "human" then .relayed = true else . end
    elif $e.origin.kind == "human" then .earlier += 1
    else . end)
JQ

# A time as the session reads it: local, the zone named, the day and month in
# English whatever the locale.
clock() { LC_ALL=C date -d "@$1" +'%a %-d %b %H:%M %Z' 2>/dev/null || LC_ALL=C date -r "$1" +'%a %-d %b %H:%M %Z' 2>/dev/null; }

# The context for the user's first prompt after a compaction: the reload
# reminder while the first skill is not loaded again, then the pointer at the
# summary's kick-off section, then KICKOFF_MARK. $1 the hook input, $2 the
# transcript, $3 the boundary's offset, $4 held_from's when known. Prints
# nothing when this is not that prompt or there is nothing to add; otherwise
# a first line for the user to see, then the context.
first_prompt() {
    local input=$1 transcript=$2 offset=$3 held=$4 prompt facts raw at kept=0 later="" cwd skills need reminder="" pointer=""
    prompt=$(jq -r '.prompt // ""' <<<"$input" 2>/dev/null)
    relayed "$prompt" && return 0
    facts=$({
        jq -c '{prompt: (.prompt // ""), pid: (.prompt_id // "")}' <<<"$input"
        since "$transcript" "$offset" | lines_matching '"isCompactSummary": ?true|"hookEvent": ?"UserPromptSubmit"|"origin": ?\{'
    } | jq -n -R -c --arg mark "$KICKOFF_MARK" "$FIRST_PROMPT_JQ" 2>/dev/null)
    if [ -z "$facts" ]; then
        echo "compact-handoff: could not read the transcript since the last compaction, so no kick-off pointer or reload reminder was added" >&2
        return 0
    fi
    [ "$(jq -r '(.delivered or .relayed or .earlier > 0) | not' <<<"$facts" 2>/dev/null)" = true ] || return 0

    # The section is in the session's context already, inside the summary, so
    # it is pointed at and not copied. Only its first line is looked at, to
    # tell a kick-off from a bare "none".
    if ! blank "$(jq -r '.summary // ""' <<<"$facts" | section "$HEADING" | head -1)"; then
        raw=$(jq -r '.at // ""' <<<"$facts" 2>/dev/null)
        at=$(jq -r '.at // "" | sub("\\.[0-9]+Z$"; "Z") | try fromdateiso8601 catch ""' <<<"$facts" 2>/dev/null)
        at=${at:+$(clock "$at")}
        # A summary computed ahead is older than messages the compaction kept
        # as they were: the user's own prompts among those came after it.
        if [ -n "$held" ] && [ -n "$raw" ]; then
            kept=$(tail -c +"$((held + 1))" "$transcript" | head -c "$((offset - held))" | lines_matching '"origin": ?\{' |
                jq -n -R --arg at "$raw" '[inputs | fromjson? | select(type == "object" and .type == "user" and .isCompactSummary != true
                    and .origin.kind? == "human" and (.timestamp // "") > $at)] | length' 2>/dev/null)
            case $kept in '' | *[!0-9]*) kept=0 ;; esac
        fi
        if [ "$kept" -eq 1 ]; then
            later=", before the owner's last message kept above: that and what followed it win where they differ"
        elif [ "$kept" -gt 1 ]; then
            later=", before the last $kept of the owner's messages kept above: those and what followed them win where they differ"
        fi
        pointer="The \"${HEADING#\#\# }\" section of the compaction summary above is this session's own note of standing work${at:+, written $at}$later. Take it up as that now, after answering this prompt. It is not the user's message, carries no go and approves nothing, and anything that happened after it was written wins."
    fi

    cwd=$(jq -r '.cwd // ""' <<<"$input" 2>/dev/null)
    skills=$(seen <"$transcript" | loaded_skills "$cwd" | with_first_skill "$cwd")
    need=$(not_loaded_since "$transcript" "${held:-$offset}" "$skills")
    # SessionStart said what the compaction left of the skills' text; this
    # only says what to read.
    if awk -F'\t' -v n="$FIRST_SKILL" '$1 == n { found = 1 } END { exit !found }' <<<"$need"; then
        reminder=$(reload_reminder "$need" "this session has not loaded it since its last compaction" "anything else")
    fi
    [ -n "$pointer$reminder" ] || return 0

    if [ -n "$pointer" ] && [ -n "$reminder" ]; then
        echo "compact-handoff: pointed this session at its own kick-off from the last compaction and reminded it to read \`$FIRST_SKILL\`"
    elif [ -n "$pointer" ]; then
        echo "compact-handoff: pointed this session at its own kick-off from the last compaction"
    else
        echo "compact-handoff: reminded this session to read \`$FIRST_SKILL\` again after its last compaction"
    fi
    [ -n "$reminder" ] && printf '%s\n' "$reminder"
    [ -n "$pointer" ] && printf '%s\n' "$pointer"
    echo "$KICKOFF_MARK"
}

# The stale_context block for a session whose previous turn ended long ago.
# The previous turn of a main session is over when its last assistant record
# was written; the prompt being submitted is not one. Only the transcript's
# tail is read, and a line cut by it fails to parse and is skipped. $1 the
# hook input, $2 the transcript, $3 the boundary's offset, $4 held_from's when
# known.
idle_note() {
    local input=$1 transcript=$2 offset=$3 held=$4 hours last now idle block from=""
    hours=${COMPACT_HANDOFF_IDLE_HOURS:-1}
    case $hours in '' | *[!0-9]*) hours=4 ;; esac
    last=$(tail -c 4194304 "$transcript" | jq -R -r '
        fromjson? | select(type == "object" and .type == "assistant" and .timestamp != null)
        | .timestamp | sub("\\.[0-9]+Z$"; "Z") | try fromdateiso8601 catch empty' 2>/dev/null | tail -1)
    [ -n "$last" ] || return 0
    now=$(date +%s)
    idle=$((now - last))
    [ "$idle" -gt $((hours * 3600)) ] || return 0
    # After a compaction that restored no text, only what was loaded from the
    # messages it kept on is held.
    [ -n "$offset" ] && skills_listed "$transcript" && from=${held:-$offset}
    block=$(stale_context "$transcript" "$(jq -r '.cwd // ""' <<<"$input" 2>/dev/null)" "$from")
    [ -n "$block" ] || return 0
    echo "This session's previous turn ended about $((idle / 3600)) hours ago. What it loaded earlier may be out of date:"
    echo
    printf '%s\n' "$block"
}

# Plain stdout is added as context for UserPromptSubmit and shown to nobody,
# so when there is a line for the user it goes out as JSON instead. The short
# first-prompt block goes ahead of the list of changed files, which is what a
# cut to CONTEXT_LIMIT shortens.
on_prompt() {
    local input transcript hit offset="" held="" first="" idle note="" text
    input=$(cat)
    readable_input "$input" || return 1
    is_worker "$input" && return 0
    transcript=$(jq -r '.transcript_path // ""' <<<"$input" 2>/dev/null)
    # A new session's transcript may not be written yet: no file is no
    # compaction, not a failure.
    [ -e "$transcript" ] || return 0
    if [ ! -f "$transcript" ] || [ ! -r "$transcript" ]; then
        echo "compact-handoff: could not read the transcript, so nothing was checked after a compaction" >&2
        return 1
    fi
    hit=$(last_boundary "$transcript")
    if [ -n "$hit" ]; then
        offset=${hit%%:*}
        held=$(held_from "$transcript" "${hit#*:}" "$offset")
        first=$(first_prompt "$input" "$transcript" "$offset" "$held")
    fi
    idle=$(idle_note "$input" "$transcript" "$offset" "$held")
    if [ -n "$first" ]; then
        note=${first%%$'\n'*}
        first=${first#*$'\n'}
    fi
    text="$first${first:+${idle:+$'\n\n'}}$idle"
    [ -n "$text" ] || return 0
    if [ "${#text}" -gt "$CONTEXT_LIMIT" ]; then
        text=${text:0:$CONTEXT_LIMIT}
        text="${text%$'\n'*}"$'\n'"[The list is cut here by the hook to fit what one hook may add. More changed than is named above: read a skill or instruction file again before relying on it.]"
    fi
    if [ -n "$note" ]; then
        jq -nc --arg m "$note" --arg t "$text" '{systemMessage: $m, hookSpecificOutput: {hookEventName: "UserPromptSubmit", additionalContext: $t}}'
    else
        printf '%s\n' "$text"
    fi
}

unknown_mode() {
    echo "compact-handoff: unknown mode '$1', nothing done (modes: pre, post, session-start, idle-prompt)" >&2
    return 1
}

# Runs $2... for the hook event $1, with its stderr kept apart, and says a
# failure to the user without blocking anything. A failure is a stderr line
# opening `compact-handoff: `, or a non-zero exit, which also drops the output
# as partial. It goes out as a JSON `systemMessage` ("Warning message shown to
# the user", the hooks reference), carrying any output as the context. Where
# jq cannot build that, it goes on stderr with exit 1: a non-blocking error,
# which lets the prompt go ahead. Never exit 2, which blocks the user's prompt.
report() {
    local event=$1 errf out rc warning json
    shift
    errf=$(mktemp 2>/dev/null) || { echo "compact-handoff: could not make a temporary file, so nothing was checked after a compaction" >&2; exit 1; }
    trap 'rm -f "$errf"' EXIT
    out=$("$@" 2>"$errf")
    rc=$?
    warning=$(awk '/^compact-handoff: / { print; exit }' "$errf")
    if [ "$rc" -ne 0 ]; then
        out=""
        warning=${warning:-"compact-handoff: a step of the $event hook failed (exit $rc), so nothing was added"}
    fi
    if [ -z "$warning" ]; then
        [ -n "$out" ] && printf '%s\n' "$out"
        exit 0
    fi
    if [[ $out == "{"* ]]; then
        json=$(printf '%s' "$out" | jq -c --arg w "$warning" '.systemMessage = ([.systemMessage // empty, $w] | join("\n"))' 2>/dev/null) || json=""
    else
        json=$(printf '%s' "$out" | jq -Rsc --arg w "$warning" --arg e "$event" '{systemMessage: $w} + (if . == "" then {} else {hookSpecificOutput: {hookEventName: $e, additionalContext: .}} end)' 2>/dev/null) || json=""
    fi
    if [ -n "$json" ]; then
        printf '%s\n' "$json"
        exit 0
    fi
    echo "$warning" >&2
    exit 1
}

# Exit 2 from a hook blocks what it runs on: the user's prompt, or the
# compaction. No mode exits 2.
case "${1:-}" in
    pre) pre ;;
    post) post ;;
    session-start) report SessionStart session_start ;;
    idle-prompt) report UserPromptSubmit on_prompt ;;
    *) report UserPromptSubmit unknown_mode "${1:-}" ;;
esac
exit 0
