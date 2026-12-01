#!/usr/bin/env bash
# Exercises claude-usage-tally --strong-share, with and without --since, against
# a throwaway transcript root.
set -u

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TALLY="$HERE/../claude-usage-tally"

pass=0
fail=0
check() { if eval "$2"; then pass=$((pass + 1)); printf 'ok   - %s\n' "$1"; else fail=$((fail + 1)); printf 'FAIL - %s\n' "$1"; fi; }

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/projects/p"

# One assistant message of 1M output tokens: $40 on the strong tier, $10 on the
# mid tier (list price), at the given UTC time.
msg() {
    printf '{"type":"assistant","timestamp":"%s","message":{"id":"%s","model":"%s","usage":{"input_tokens":0,"output_tokens":1000000}}}\n' "$1" "$2" "$3"
}
now=$(date -u +%s)
iso() { date -u -r "$1" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -d "@$1" +%Y-%m-%dT%H:%M:%SZ; }
{
    msg "$(iso $((now - 3 * 86400)))" m1 claude-fable-5-2
    msg "$(iso $((now - 3600)))" m2 claude-sonnet-5-5
    msg "$(iso $((now - 60)))" m3 claude-sonnet-5-5
} >"$TMP/projects/p/s.jsonl"

out=$("$TALLY" --strong-share --root "$TMP/projects")
check "default window: the three messages, strong share 40 of 60 dollars" '[ "$out" = 67 ]'
out=$("$TALLY" --strong-share --root "$TMP/projects" --since $((now - 2 * 86400)))
check "--since drops what came before it" '[ "$out" = 0 ]'
out=$("$TALLY" --strong-share --root "$TMP/projects" --since $((now - 4 * 86400)))
check "--since keeps what came after it" '[ "$out" = 67 ]'
out=$("$TALLY" --strong-share --root "$TMP/projects" --since $((now + 3600)))
check "nothing since: nothing printed" '[ -z "$out" ]'
out=$("$TALLY" --root "$TMP/projects" --since $((now - 2 * 86400)) | head -3)
check "the full report accepts --since" '[ -n "$out" ]'

printf '\n%d passed, %d failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
