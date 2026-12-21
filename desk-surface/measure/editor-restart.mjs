#!/usr/bin/env node
// The editor's restart onto a changed config, and a shell's mark, on a
// scratch desk: nvim on a scratch notes file, started through the shell's
// `nvim` function, with a copy of this checkout's nvim config and shell
// file, so nothing of the owner's is read or touched.
//
//   node measure/editor-restart.mjs --dir D [--out runs/<name>] [--keep]
//
//   A  the editor says of itself; nothing changed yet
//   B  a config file touched: "config changed", waiting while the change
//      is under a minute old
//   C  a split: still waiting, for "more than one window"; insert mode too
//   D  back to one window, left alone: restarted on its own, at the same
//      line and top line, the card saying so; typing into it clears that
//   E  a shell whose file changed is marked; exec'ing a new one clears it
//   F  Cmd + r, r's way (the restart op) on an unchanged editor: restarted
//
// --keep leaves the desk up, with a shell marked and the editor's notice
// showing, for a screenshot run on D; `node cli.mjs stop --dir D` ends it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { testDir } from '../lib/client.mjs';
import { parseArgs, evidence, scratchRoot, scratchNotes, connectServer, sleep } from './rig.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const checkout = path.resolve(here, '..', '..');
const opt = parseArgs(process.argv.slice(2), {});
const dir = path.resolve(testDir(opt.dir));
const root = scratchRoot('editor-restart');
const ev = evidence(opt.out || path.join(here, '..', 'runs', `editor-restart-${Date.now()}`));

// The editor's config, a copy of this checkout's; the shell's files, one
// stand-in the server compares (DESK_SURFACE_SHELL_FILES).
const xdg = path.join(root, 'xdg');
fs.mkdirSync(xdg, { recursive: true });
fs.cpSync(path.join(checkout, 'nvim'), path.join(xdg, 'nvim'), { recursive: true, filter: (src) => !src.includes(`${path.sep}tests`) });
const shellFile = path.join(root, 'shellrc-standin');
fs.writeFileSync(shellFile, '# a shell file\n');
process.env.DESK_SURFACE_SHELL_FILES = shellFile;
// zsh reads this .zshrc: the owner's, then this checkout's .shellrc, whose
// desk surface block is what is measured.
const zdot = path.join(root, 'zdot');
fs.mkdirSync(zdot);
fs.writeFileSync(path.join(zdot, '.zshrc'), `source ~/.zshrc\nsource '${path.join(checkout, '.shellrc')}'\n`);

const notes = scratchNotes(root, dir, ['# Notes', '', ...Array.from({ length: 300 }, (_, i) => `- line ${i + 1} of the scratch notes`), '']);
const launchFile = path.join(dir, 'launch.json');
const launch = JSON.parse(fs.readFileSync(launchFile, 'utf8'));
launch.env = { ...launch.env, XDG_CONFIG_HOME: xdg, ZDOTDIR: zdot, DESK_EDITOR_RESTART_DIR: path.join(root, 'views') };
fs.writeFileSync(launchFile, JSON.stringify(launch));
fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ editorRestartQuietMinutes: 0.1 }));

const c = await connectServer(dir);
const result = {};
const cards = async () => (await c.call({ op: 'cards' })).cards;
const card = async (id) => (await cards()).find((x) => x.id === id);
const keys = (id, data) => c.call({ op: 'keys', id, data });
const screen = async (id) => (await c.call({ op: 'screen', id, settle: true })).screen;
async function until(what, fn, ms) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return { ok: true, ms: Date.now() - t0, v };
    if (Date.now() - t0 > ms) {
      ev.log('timeout', { what });
      return { ok: false, ms };
    }
    await sleep(500);
  }
}
const log = () => fs.readFileSync(path.join(dir, 'events.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const restarts = () => log().filter((e) => e.event === 'restart');
// The line and top line nvim shows, asked on its command line.
async function where(id) {
  await keys(id, ':echo "at" line(".") line("w0")\r');
  await sleep(600);
  const s = await screen(id);
  const m = s.lines.map((l) => /^at (\d+) (\d+)/.exec(l.trim())).find(Boolean);
  return m ? { line: Number(m[1]), top: Number(m[2]) } : null;
}

// A
const a = await until('editor', async () => (await card('notes'))?.kind === 'editor', 30000);
await sleep(3000);
result.A = { editor: a.ok, changed: (await card('notes'))?.configChanged ?? null };
await keys('notes', '150Gzt');
await sleep(500);
const before = await where('notes');
result.A.at = before;

// B
const touched = path.join(xdg, 'nvim', 'lua', 'options.lua');
fs.utimesSync(touched, new Date(), new Date());
const b = await until('config changed', async () => (await card('notes'))?.configChanged, 15000);
result.B = { seen: b.ok, ms: b.ms, changed: (await card('notes'))?.configChanged };

// C: while the change settles, a split, then insert mode, each said as what waits.
await keys('notes', ':split\r');
await sleep(1000);
const c1 = await until('settled, waiting on the split', async () => (await card('notes'))?.configChanged?.waits === 'more than one window', 90000);
await keys('notes', ':only\ri');
const c2 = await until('waiting on insert mode', async () => (await card('notes'))?.configChanged?.waits === 'in insert mode', 15000);
await keys('notes', '\x1b');
result.C = { split: c1.ok, insert: c2.ok, restartsMeanwhile: restarts().length };
ev.dump('waiting', ['notes', await screen('notes')]);
await keys('notes', '\x1b');
// Where it is now, the split gone: what the restart must come back to.
result.C.at = await where('notes');

// D: left alone past the quiet time, restarted on its own.
const d = await until('restarted', async () => (await card('notes'))?.restarted, 60000);
const dc = await card('notes');
result.D = { restarted: d.ok, ms: d.ms, note: dc?.restarted ?? null, changedAfter: dc?.configChanged ?? null, log: restarts().at(-1) ?? null };
await sleep(1500);
ev.dump('restarted', ['notes', await screen('notes')]);
result.D.at = await where('notes');
result.D.sameView = JSON.stringify(result.D.at) === JSON.stringify(result.C.at);
result.D.noteAfterTyping = (await card('notes'))?.restarted ?? null;

// E: a shell, its file changed, then a new shell exec'd in its place.
const sh = (await c.call({ op: 'shell', id: 'sh1', cwd: root, cols: 100, rows: 30 })).session.id;
await until('shell prompt', async () => (await screen(sh)).lines.some((l) => l.trim()), 15000);
await sleep(2500);
result.E = { before: (await card(sh))?.configChanged ?? null };
fs.appendFileSync(shellFile, '# changed\n');
const e1 = await until('shell marked', async () => (await card(sh))?.configChanged, 15000);
result.E.marked = e1.ok ? (await card(sh)).configChanged : null;
await sleep(1100);
await keys(sh, 'exec zsh -l\r');
const e2 = await until('mark cleared', async () => !(await card(sh))?.configChanged, 20000);
result.E.clearedByExec = e2.ok;

// F: the restart op on the unchanged editor, as Cmd + r, r sends it.
await keys('notes', '40Gzt');
await sleep(500);
const fBefore = await where('notes');
const f = (await c.call({ op: 'restart', id: 'notes' }, 60000)).result;
await sleep(1500);
result.F = { result: f, sameView: JSON.stringify(await where('notes')) === JSON.stringify(fBefore) };

if (opt.keep) {
  // For a screenshot: the shell marked again, and the editor restarted on
  // its own again, its notice left showing (no typing after it).
  fs.appendFileSync(shellFile, '# changed again\n');
  await until('shell marked again', async () => (await card(sh))?.configChanged, 15000);
  fs.utimesSync(touched, new Date(), new Date());
  const k = await until('restarted again', async () => (await card('notes'))?.restarted, 120000);
  result.keep = { restarted: k.ok, note: (await card('notes'))?.restarted ?? null, shell: (await card(sh))?.configChanged ?? null };
}

ev.log('result', result);
console.log(JSON.stringify({ dir, root, evidence: ev.dir, notes, ...result }, null, 2));
c.close();
if (!opt.keep) {
  const { client } = await import('../lib/client.mjs');
  const c2 = await client(dir);
  await c2.call({ op: 'holder-shutdown' }).catch(() => {});
  await sleep(1000);
  fs.rmSync(root, { recursive: true, force: true });
}
