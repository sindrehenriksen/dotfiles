#!/usr/bin/env node
// Run by Claude Code on the hook events of the desk's plugin
// (lib/claude.mjs, hooksPlugin): appends one line saying which event fired
// to $DESK_SURFACE_HOOKS/$DESK_SURFACE_ID.ndjson. Only the event's name,
// notification type, tool name and ids go in, never a tool's input.
// Prints nothing (some hooks' output becomes context) and always succeeds,
// so a broken desk never gets in a session's way.
import fs from 'node:fs';
import path from 'node:path';

const t = Date.now();
const dir = process.env.DESK_SURFACE_HOOKS;
const id = process.env.DESK_SURFACE_ID;
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => (input += c));
process.stdin.on('end', () => {
  try {
    if (!dir || !id || !/^[\w.-]+$/.test(id)) return;
    const p = JSON.parse(input);
    const rec = { t, ev: p.hook_event_name, type: p.notification_type, tool: p.tool_name, sid: p.session_id, agent: p.agent_id };
    fs.appendFileSync(path.join(dir, `${id}.ndjson`), JSON.stringify(rec) + '\n', { mode: 0o600 });
  } catch {}
});
