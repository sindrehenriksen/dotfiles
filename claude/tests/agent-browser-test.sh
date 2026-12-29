#!/usr/bin/env bash
# Exercises claude/agent-browser against a stub binary and stand-in processes:
# no browser is started, so no window can open.
set -u

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
GUARD="$HERE/../agent-browser"

pass=0
fail=0
ok()  { pass=$((pass + 1)); printf 'ok   - %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf 'FAIL - %s\n' "$1"; }
is()  { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (got '$2', want '$3')"; fi; }

tmp=$(mktemp -d)
daemons=()
cleanup() {
    local d
    for d in ${daemons[@]+"${daemons[@]}"}; do
        pkill -P "$d" 2> /dev/null
        kill "$d" 2> /dev/null
    done
    rm -rf "$tmp"
}
trap cleanup EXIT

mkdir -p "$tmp/guard" "$tmp/real" "$tmp/sockets" "$tmp/home" "$tmp/work"
ln -s "$GUARD" "$tmp/guard/agent-browser"
cat > "$tmp/real/agent-browser" << 'EOF'
#!/usr/bin/env bash
printf '[%s]' "$@"
[ "${STUB_STDIN:-}" ] && cat
exit "${STUB_RC:-0}"
EOF
chmod +x "$tmp/real/agent-browser"

export PATH="$tmp/guard:$tmp/real:$PATH" HOME="$tmp/home" AGENT_BROWSER_SOCKET_DIR="$tmp/sockets"
unset AGENT_BROWSER_SESSION AGENT_BROWSER_NAMESPACE AGENT_BROWSER_HEADED AGENT_BROWSER_CONFIG
cd "$tmp/work" || exit 1

# A daemon stand-in: a shell whose child carries a browser's arguments.
daemon() { # pid file, browser arguments
    mkdir -p "$(dirname "$1")"
    bash -c '(exec -a "$0" sleep 60) & wait' "$2" > /dev/null 2>&1 &
    daemons+=("$!")
    echo "$!" > "$1"
    local i
    for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
        pgrep -P "$!" -f -- --remote-debugging-port > /dev/null 2>&1 && return
        sleep 0.1
    done
}
daemon "$tmp/sockets/win.pid" "chrome --remote-debugging-port=0"
daemon "$tmp/sockets/default.pid" "chrome --remote-debugging-port=0"
daemon "$tmp/sockets/namespaces/ns/run/other.pid" "chrome --remote-debugging-port=0"
daemon "$tmp/sockets/quiet.pid" "chrome --remote-debugging-port=0 --headless=new"
echo 999999 > "$tmp/sockets/gone.pid"

allow() { # label, args...
    local label=$1 out rc
    shift
    out=$(agent-browser "$@" 2>&1)
    rc=$?
    is "$label" "$rc $out" "0 $(printf '[%s]' "$@")"
}
deny() { # label, args...
    local label=$1 out rc
    shift
    out=$(agent-browser "$@" 2>&1)
    rc=$?
    case "$rc $out" in
        "1 agent-browser: refused"*--user-watching*) ok "$label" ;;
        *) bad "$label (got $rc $out)" ;;
    esac
}

deny  "snapshot on a window"           --session win snapshot
deny  "session after the command"      click @e1 --session win
deny  "open without --headed"          --session win --restore open about:blank
deny  "open with --headed false"       --session win --headed false open about:blank
deny  "a flag value is not a command"  --session win --user-agent close snapshot
deny  "a restore key is not a command" --session win --restore key snapshot
deny  "tab close"                      --session win tab close
deny  "default session"                snapshot
deny  "namespace"                      --session other --namespace ns snapshot
allow "close"                          --session win close
allow "close after bare --restore"     --session win --restore close
allow "close --all"                    close --all
allow "open again, headed"             --session win --restore --headed open about:blank
allow "session list"                   --session win session list
allow "help for a command"             --session win click --help
allow "headless session"               --session quiet snapshot
allow "stale pid file"                 --session gone snapshot
allow "no daemon"                      --session none --headed open about:blank

AGENT_BROWSER_SESSION=win deny "session from the environment" snapshot
AGENT_BROWSER_HEADED=1 allow "open headed by environment" --session win open about:blank
echo '{"headed": true}' > agent-browser.json
allow "open headed by config"          --session win open about:blank
rm agent-browser.json

is "--user-watching is stripped" \
    "$(agent-browser --session win --user-watching snapshot -i)" "[--session][win][snapshot][-i]"
is "arguments stay whole" \
    "$(agent-browser fill @e1 'a  b *' '' --session quiet)" "[fill][@e1][a  b *][][--session][quiet]"
is "stdin passes" "$(echo in | STUB_STDIN=1 agent-browser --session quiet eval --stdin)" \
    "[--session][quiet][eval][--stdin]in"
STUB_RC=7 agent-browser --session quiet snapshot > /dev/null
is "exit code passes" "$?" 7

cp "$GUARD" "$tmp/work/agent-browser"
is "a second copy of the guard is passed over" \
    "$(PATH="$tmp/work:$PATH" agent-browser --session quiet snapshot)" "[--session][quiet][snapshot]"

printf '%s passed, %s failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
