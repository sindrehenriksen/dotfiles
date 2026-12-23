# shellcheck shell=bash
# Sourced, never run: how far a rate-limit window has run, and whether its use is
# ahead of that. statusline.sh marks its 5h: and w: segments with it and desk's
# usage input (desk_write_usage in desk-lib/steps.sh) reports it, so the two
# never disagree about a seat's pace.
#
# A seat (a Claude Code config dir, by name) counts its weekly window in calendar
# time or in working hours only. Work seats (.claude-work, .claude-work-<n>) count
# weekdays 09-17 local time, so the nights and weekends they sit idle do not make
# the week look slower than it is; every other seat, the personal ~/.claude among
# them, counts calendar time, since it is used evenings, nights and weekends and
# runs unattended at night. A line in ${XDG_CONFIG_HOME:-~/.config}/claude-week-basis
# (machine-local, optional) sets one seat's basis instead:
#   <seat> calendar
#   <seat> hours <days> <start>-<end>     e.g. ".claude-work hours 12345 9-17"
# with days as digits, 0 for Sunday, and whole hours from 0 to 24. A malformed
# line is skipped. The five-hour window is always calendar time.
#
# The desk's seats line labels the week by when it resets, as the local weekday
# and hour (usage_reset_label): Tue 10h. The status line, short of room, says the
# calendar days left.

# Whether the models' own weekly limits are shown: off unless the file
# ${XDG_CONFIG_HOME:-~/.config}/claude-model-limits exists (machine-local; its
# content is not read). On, the status line shows f:<left>% or fs:<share>%, the
# desk's seats line f:<left>%, and desk's usage input carries model_windows and
# strong_share. desk-surface/lib/tiles.mjs tests for the same file.
usage_model_limits_on() {
	[ -e "${XDG_CONFIG_HOME:-$HOME/.config}/claude-model-limits" ]
}

# A window is ahead of pace when more than this percent of its elapsed share is
# used: 110 is 10% ahead.
USAGE_PACE_PERCENT=110

# usage_week_basis <seat>: "calendar", or "hours <days> <start> <end>".
usage_week_basis() {
	local seat=$1 file="${XDG_CONFIG_HOME:-$HOME/.config}/claude-week-basis" s basis days hrs ws we
	if [ -r "$file" ]; then
		# The last line may lack a newline, and any line may end in CRLF.
		while read -r s basis days hrs _ || [ -n "$s" ]; do
			basis=${basis%$'\r'} days=${days%$'\r'} hrs=${hrs%$'\r'}
			[ "$s" = "$seat" ] || continue
			case $basis in
				calendar)
					echo calendar
					return
					;;
				hours)
					ws=${hrs%%-*} we=${hrs#*-}
					case $days in '' | *[!0-6]*) continue ;; esac
					case $ws in '' | *[!0-9]*) continue ;; esac
					case $we in '' | *[!0-9]*) continue ;; esac
					ws=$((10#$ws)) we=$((10#$we))
					[ "$ws" -lt "$we" ] && [ "$we" -le 24 ] || continue
					echo "hours $days $ws $we"
					return
					;;
			esac
		done <"$file"
	fi
	case $seat in
		.claude-work | .claude-work-[0-9]*) echo "hours 12345 9 17" ;;
		*) echo calendar ;;
	esac
}

# jq definitions for counting time in a basis, shared by the functions below.
_USAGE_JQ_DEFS='
	# The epoch of hour $h on local date $d ([year, month, day]): the wall time
	# read as UTC, less the UTC offset in force then, found in two steps so a
	# daylight-saving change between the two is settled. Hour 24 is 00:00 of
	# the date after.
	def offset: floor as $t | ($t | localtime | mktime) - $t;
	def wall($d; $h):
		([$d[0], $d[1], $d[2], $h, 0, 0, 0, 0] | mktime) as $e
		| ($e - ($e | offset)) as $g | $e - ($g | offset);
	# Working time in [$from, $to], in seconds: on the days $d, between the
	# hours $ws and $we, local time (TZ). Each local date in reach is taken
	# once, so a 23- or 25-hour day is neither skipped nor counted twice.
	def worked($from; $to; $d; $ws; $we):
		[range($from - 86400; $to + 86400; 21600) | localtime | [.[0:3], .[6]]]
		| unique
		| map(select(.[1] as $w | $d | index($w))
			| ([wall(.[0]; $ws), $from] | max) as $a
			| ([wall(.[0]; $we), $to] | min) as $b
			| if $b > $a then $b - $a else 0 end)
		| add // 0;
	# The same, with an "hours <days> <start> <end>" basis as words.
	def worked_in($from; $to; $b):
		worked($from; $to; ($b[1] | split("") | map(tonumber)); ($b[2] | tonumber); ($b[3] | tonumber));
'

# usage_elapsed_percent <reset epoch> <window seconds> <now epoch> <basis...>:
# the share of the window gone by now, 0 to 100, unrounded, with the basis as
# usage_week_basis prints it. Nothing when it cannot be told.
usage_elapsed_percent() {
	local reset=$1 len=$2 now=$3
	shift 3
	case $reset in '' | *[!0-9]*) return ;; esac
	case $len in '' | *[!0-9]*) return ;; esac
	case $now in '' | *[!0-9]*) return ;; esac
	jq -n --argjson reset "$reset" --argjson len "$len" --argjson now "$now" --arg basis "$*" "$_USAGE_JQ_DEFS"'
		($reset - $len) as $start
		| ($basis | split(" ")) as $b
		| if $b[0] == "hours" then
			[worked_in($start; ([$now, $reset] | min); $b), worked_in($start; $reset; $b)]
		  else [$now - $start, $len] end
		| if .[1] > 0 then .[0] / .[1] * 100 | if . < 0 then 0 elif . > 100 then 100 else . end else empty end
	' 2>/dev/null
}

# usage_reset_label <reset epoch> <now epoch>: the reset as the week's label,
# the local weekday and the hour on the 24-hour clock, the hour as two digits
# and followed by h so the ":<left>%" after it never reads as minutes:
# Tue 10h, Thu 02h. A week's reset is under seven days away, so the weekday
# alone says which day. Nothing once the reset has passed.
usage_reset_label() {
	local reset=$1 now=$2
	case $reset in '' | *[!0-9]*) return ;; esac
	case $now in '' | *[!0-9]*) return ;; esac
	[ "$reset" -gt "$now" ] || return
	jq -rn --argjson reset "$reset" '
		$reset | localtime
		| "\(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][.[6]]) \(.[3] | if . < 10 then "0\(.)" else tostring end)h"
	' 2>/dev/null
}

# usage_ahead <used percent> <elapsed percent>: true when the window is ahead of
# pace, used more than USAGE_PACE_PERCENT percent of the elapsed share.
usage_ahead() {
	awk -v u="$1" -v e="$2" -v p="$USAGE_PACE_PERCENT" 'BEGIN { exit !(u * 100 > e * p) }'
}
