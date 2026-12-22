#!/usr/bin/env node
// Does a hosted session start as one started in a terminal? Three scratch
// sessions on the same seat, side by side:
//
//   terminal  an interactive login shell in a pty, with `claude …` typed at
//             its prompt, as in a terminal tab
//   hosted    how the desk starts a session now: the login shell runs
//             `claude "$@"`, then stays (lib/launch.mjs)
//   direct    how slices 1 to 3 started one: the binary itself
//
// A SessionStart hook (envdump.mjs) records each Claude Code process's
// environment as names with value hashes, and its command line. Compared:
// the names each has that another lacks, the names whose values differ, the
// command line with paths named rather than shown, Claude Code's own
// /status setting sources, whether the seat's own hooks ran, and the time
// to an idle prompt box. No value is printed.
//
//   node measure/startup.mjs [--out runs/<name>]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { startServer, client } from '../lib/client.mjs';
import { launch } from './scratch.mjs';
import { claudeArgsOf } from '../lib/launch.mjs';
import { parseArgs, evidence, harness, scratchRoot, sleep, finish } from './rig.mjs';

const opt = parseArgs(process.argv.slice(2), {});
const root = fs.realpathSync(scratchRoot('startup'));
const stateDir = path.join(root, 'state');
const ev = evidence(opt.out || path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'runs', `startup-${Date.now()}`));
const shell = process.env.SHELL || '/bin/zsh';
const dumps = path.join(root, 'dumps');
fs.mkdirSync(dumps);
const probe = path.join(root, 'probe.json');
fs.writeFileSync(probe, JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: `'${process.execPath}' '${new URL('./envdump.mjs', import.meta.url).pathname}' '${dumps}'`, timeout: 10 }] }] } }));

await startServer(stateDir);
const c = await client(stateDir);
const h = harness(c);
const sids = {};
const startedAt = {};

const q = (a) => `'${a.replace(/'/g, `'\\''`)}'`;
const kinds = ['terminal', 'hosted', 'direct'];
// A run that fails still ends everything it started.
process.on('unhandledRejection', async (e) => {
  console.error(e);
  console.log(JSON.stringify(await finish(c, root, kinds.map((id) => path.join(root, id))).catch((x) => x.message)));
  process.exit(1);
});
for (const id of kinds) {
  const l = launch({ root, id, extraSettings: probe, shell: id === 'direct' ? null : shell, sessionId: (sids[id] = randomUUID()) });
  startedAt[id] = Date.now();
  if (id === 'terminal') {
    // The shell alone, then the command typed at its prompt.
    const own = claudeArgsOf(l.args);
    await c.call({ op: 'spawn', id, kind: 'shell', file: shell, args: ['-l', '-i'], cwd: l.cwd, env: l.env, cols: 120, rows: 40 });
    await h.until(id, (_, s) => s.lines.some((x) => x.trim()), 15000, 200);
    await sleep(1500);
    await h.keys(id, `claude ${own.map(q).join(' ')}\r`);
  } else {
    await c.call({ op: 'spawn', ...l, cols: 120, rows: 40 });
  }
}

// Each to its prompt box: the folder trusted, start-up notices closed.
const upMs = {};
await Promise.all(
  kinds.map(async (id) => {
    for (let i = 0; i < 120; i++) {
      const { state, screen } = await h.read(id, false);
      if (state.state === 'idle' && state.vim) return (upMs[id] = Date.now() - startedAt[id]);
      if (state.trust) {
        // As the trust recipe does: only keys into a dialog that is drawn
        // and has the cursor on its selection.
        if (!state.trust.cursorOnSelected) {
          await sleep(300);
          continue;
        }
        if (state.trust.selected !== 'yes') {
          await h.keys(id, '\x1b[B');
          await h.until(id, (st) => st.trust?.selected === 'yes' && st.trust.cursorOnSelected, 5000, 100);
        }
        await h.keys(id, '\r');
      } else if (state.state === 'other' && screen.lines.some((x) => /esc to close$/i.test(x.trim()))) await h.keys(id, '\x1b');
      await sleep(500);
    }
    upMs[id] = null;
  }),
);

// Claude Code's own account of where its settings came from.
const status = {};
for (const id of kinds) {
  await h.keys(id, '/status');
  await sleep(600);
  await h.keys(id, '\r');
  await sleep(2500);
  const { screen } = await h.read(id);
  ev.dump(`status-${id}`, [id, screen]);
  status[id] = screen.lines.map((l) => l.trim()).filter((l) => /setting|sources?:|config|login|account|model/i.test(l));
  await h.keys(id, '\x1b');
  await sleep(500);
}
await sleep(1000);

// Paths are named, not shown.
const home = os.homedir();
const names = [
  [process.env.CLAUDE_WORK_SETTINGS, '<work settings file>'],
  [process.env.CLAUDE_PERSONAL_SETTINGS, '<personal settings file>'],
  [path.join(stateDir, 'plugin'), '<desk hooks plugin>'],
  [root, '<scratch>'],
  [process.env.CLAUDE_CONFIG_DIR, '<seat>'],
  [home, '~'],
].filter(([p]) => p);
const named = (s) => names.reduce((t, [p, n]) => t.split(p).join(n), s).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<session id>');

const dump = {};
for (const id of kinds) {
  const f = path.join(dumps, `env-${sids[id]}.json`);
  dump[id] = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null;
}
function compare(a, b) {
  const A = dump[a]?.env ?? {};
  const B = dump[b]?.env ?? {};
  return {
    [`only in ${a}`]: Object.keys(A).filter((k) => !(k in B)),
    [`only in ${b}`]: Object.keys(B).filter((k) => !(k in A)),
    'same name, other value': Object.keys(A).filter((k) => k in B && A[k] !== B[k]),
    same: Object.keys(A).filter((k) => k in B && A[k] === B[k]).length,
  };
}
const recorded = fs.existsSync(path.join(root, '.state', 'session-events')) ? fs.readdirSync(path.join(root, '.state', 'session-events')) : [];
const result = {
  shell,
  upMs,
  hookRan: Object.fromEntries(kinds.map((id) => [id, !!dump[id]])),
  seatHooksRan: Object.fromEntries(kinds.map((id) => [id, recorded.some((f) => f.startsWith(sids[id]))])),
  command: Object.fromEntries(kinds.map((id) => [id, dump[id] && named(dump[id].command)])),
  parent: Object.fromEntries(kinds.map((id) => [id, dump[id] && named(dump[id].parent)])),
  hostedVsTerminal: compare('terminal', 'hosted'),
  directVsTerminal: compare('terminal', 'direct'),
  status: Object.fromEntries(Object.entries(status).map(([id, rows]) => [id, rows.map(named)])),
};
fs.writeFileSync(path.join(ev.dir, 'summary.json'), JSON.stringify(result, null, 1) + '\n');
console.log(JSON.stringify(result, null, 1));
console.log(JSON.stringify(await finish(c, root, kinds.map((id) => path.join(root, id)))));
c.close();
