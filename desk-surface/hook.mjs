#!/usr/bin/env node
// Run by Claude Code on the hook events of the desk's plugin
// (lib/claude.mjs, hooksPlugin): appends one line saying which event fired
// to $DESK_SURFACE_HOOKS/$DESK_SURFACE_ID.ndjson. Only the event's name,
// notification type, tool name, ids, the session's seat, directory and
// transcript path, and why it started or ended go in, never a tool's input.
// The seat and paths are how the server learns a session `claude` typed in
// a terminal runs, which it then resumes there on a restore; the shell the
// owner's `claude` function started it from, and where that shell looks for
// a restart marker, are how a restart resumes it in that shell
// (lib/restart.mjs).
// Prints nothing (some hooks' output becomes context), always succeeds and
// exits as soon as the line is written, or after a second if its input
// never ends: Claude Code waits for some hooks before it goes on. A
// failure goes to the event log, never in the session's way.
import fs from 'node:fs';
import path from 'node:path';

const t = Date.now();
const dir = process.env.DESK_SURFACE_HOOKS;
const id = process.env.DESK_SURFACE_ID;
const fail = (error) => {
  try {
    if (dir) fs.appendFileSync(path.join(path.dirname(dir), 'events.log'), JSON.stringify({ t: new Date().toISOString(), src: 'hook', event: 'hook-error', id, error }) + '\n', { mode: 0o600 });
  } catch {}
};
setTimeout(() => (fail('input never ended'), process.exit(0)), 1000).unref();
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => (input += c));
process.stdin.on('end', () => {
  try {
    if (!dir || !id || !/^[\w.-]+$/.test(id)) return fail('no desk id or hooks dir');
    const p = JSON.parse(input);
    // v is HOOK_VERSION in lib/claude.mjs (the protocol is described
    // there), written out so a hook loads nothing.
    const rec = { v: 1, t, ev: p.hook_event_name, type: p.notification_type, tool: p.tool_name, sid: p.session_id, agent: p.agent_id };
    if (p.hook_event_name === 'SessionStart' || p.hook_event_name === 'SessionEnd') {
      Object.assign(rec, { seat: process.env.CLAUDE_CONFIG_DIR, cwd: p.cwd, transcript: p.transcript_path, why: p.source ?? p.reason });
    }
    // Whether Ctrl+G reaches the desk's script, and so hands over a draft
    // rather than opening the owner's editor (draft-editor.sh).
    if (p.hook_event_name === 'SessionStart' && path.basename(process.env.VISUAL ?? '') === 'draft-editor.sh') rec.handsDraft = true;
    if (p.hook_event_name === 'SessionStart' && /^\d+$/.test(process.env.__CLAUDE_FN_SHELL ?? '')) {
      // The directory is the expression `__claude-restart-cmd` in .shellrc
      // reads (restartable_marker_dir in claude/desk-lib/restartable.sh).
      const env = process.env;
      Object.assign(rec, { shell: Number(env.__CLAUDE_FN_SHELL), restartDir: env.CLAUDE_RESTART_DIR || `${env.XDG_RUNTIME_DIR || '/tmp'}/claude-restart` });
    }
    fs.appendFileSync(path.join(dir, `${id}.ndjson`), JSON.stringify(rec) + '\n', { mode: 0o600 });
  } catch (e) {
    fail(e.message);
  } finally {
    process.exit(0);
  }
});
