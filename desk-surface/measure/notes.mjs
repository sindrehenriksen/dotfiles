#!/usr/bin/env node
// The notes in a hosted pty: does the editor setup that already handles a
// notes file other processes write while it is open still work when the
// editor runs under the holder? On a scratch notes file (rig.scratchNotes).
//
//   node measure/notes.mjs [--out runs/<name>]
//
//   reload    the file changes on disk, the buffer is unchanged: seen
//             before a focus report? after one (what staging sends)?
//   merge     the file changes under unsaved edits, then a focus report
//   autosave  an edit, then leaving insert mode, then losing focus
//   crash     the holder killed and the server started again
import fs from 'node:fs';
import path from 'node:path';
import { connect } from '../lib/ndjson.mjs';
import { client, startServer } from '../lib/client.mjs';
import { parseArgs, evidence, scratchRoot, scratchNotes, sleep, alive } from './rig.mjs';

const opt = parseArgs(process.argv.slice(2), {});
const root = scratchRoot('notes');
const stateDir = path.join(root, 'state');
const ev = evidence(opt.out || path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'runs', `notes-${Date.now()}`));
const notesFile = scratchNotes(root, stateDir);

await startServer(stateDir);
let c = await client(stateDir);
const result = { editor: process.env.VISUAL || process.env.EDITOR || 'vim' };
const screen = async () => (await c.call({ op: 'screen', id: 'notes', settle: true })).screen;
const shows = (s, re) => s.lines.some((l) => re.test(l));
const keys = (data) => c.call({ op: 'keys', id: 'notes', data });
async function waitFor(re, ms) {
  const t0 = Date.now();
  for (;;) {
    const s = await screen();
    if (shows(s, re)) return { seen: true, ms: Date.now() - t0, s };
    if (Date.now() - t0 > ms) return { seen: false, ms, s };
    await sleep(200);
  }
}
const append = (line) => fs.appendFileSync(notesFile, line + '\n');

{
  const r = await waitFor(/buy rope for the boat/, 15000);
  result.opened = { seen: r.seen, ms: r.ms };
  ev.dump('opened', ['notes', r.s]);
}

// reload
append('- written by another process while the editor was open');
const before = await waitFor(/written by another process/, 3000);
await keys('\x1b[I');
const after = await waitFor(/written by another process/, 3000);
result.reload = { seenWithoutFocus: before.seen, seenAfterFocusReport: after.seen, ms: after.ms, said: after.s.lines.find((l) => /changed on disk/.test(l))?.trim() ?? null };
ev.dump('reload', ['before focus', before.s], ['after focus', after.s]);

// Leaves insert mode: the first Esc may only close a completion menu.
const esc = async () => {
  await keys('\x1b');
  await sleep(400);
  await keys('\x1b');
  await sleep(400);
};
const onDisk = (re) => re.test(fs.readFileSync(notesFile, 'utf8'));

// autosave
await keys('Go- autosave on leaving insert mode');
await sleep(300);
await esc();
await sleep(1000);
result.autosave = { onInsertLeave: onDisk(/autosave on leaving insert mode/) };
await keys('o- autosave on losing focus');
await sleep(300);
await keys('\x1b[O');
await sleep(1500);
result.autosave.onFocusLostInInsert = onDisk(/autosave on losing focus/);
await esc();
await keys('\x1b[I');
await sleep(800);

// merge: an unsaved edit made from normal mode (no insert, so no save on
// leaving it), a write on disk, then focus.
await keys('\x1b[O');
await sleep(300);
await keys(":call append('$', '- typed in the editor, not saved yet')\r");
await sleep(500);
append('- a second line from another process');
await keys('\x1b[I');
const told = await waitFor(/changed on disk/, 4000);
result.merge = { said: told.s.lines.find((l) => /changed on disk/.test(l))?.trim() ?? null };
ev.dump('merge-said', ['after focus', told.s]);
// The message waits for Enter; then the merge split.
if (/Press ENTER/.test(told.s.lines.join('\n'))) await keys('\r');
const merged = await waitFor(/take theirs/, 4000);
Object.assign(result.merge, { mergeShown: merged.seen, ms: merged.ms, bar: merged.s.lines.find((l) => /take theirs/.test(l))?.trim() ?? null, savedOverTheirs: !onDisk(/second line from another process/) });
ev.dump('merge', ['merge split', merged.s]);
// Keep both sides, as the bar says: take theirs into the buffer, save, close.
if (merged.seen) {
  await keys('do');
  await sleep(300);
  await keys(':w\r');
  await sleep(800);
  await keys('q');
  await sleep(500);
}
result.merge.fileKeptBoth = onDisk(/typed in the editor/) && onDisk(/second line from another process/);
ev.dump('after-merge', ['notes', await screen()]);
await esc();

// crash
{
  const hc = await connect(path.join(stateDir, 'holder.sock'));
  const holderPid = (await hc.request({ op: 'ping' })).pid;
  const editorPid = (await hc.request({ op: 'list' })).sessions.find((s) => s.id === 'notes').pid;
  hc.close();
  // Typed and left in insert mode: only the swap file has it.
  await keys('o- typed just before the crash');
  await sleep(1500);
  c.close();
  process.kill(holderPid, 'SIGKILL');
  for (let i = 0; i < 50 && alive(editorPid); i++) await sleep(100);
  const t0 = Date.now();
  await startServer(stateDir);
  c = await client(stateDir);
  // A terminal gone with the holder comes back on a restore, as any does.
  const restored = await c.call({ op: 'restore', ids: ['notes'] });
  result.restoreLine = restored.account.line;
  const back = await waitFor(/buy rope for the boat|E325: ATTENTION/, 15000);
  const s = back.s;
  result.crash = {
    editorGone: !alive(editorPid),
    backMs: Date.now() - t0,
    showsFile: back.seen,
    swapPrompt: shows(s, /ATTENTION|swap file/i),
    typedJustBeforeKept: /typed just before the crash/.test(fs.readFileSync(notesFile, 'utf8')),
  };
  ev.dump('after-crash', ['notes', s]);
  if (result.crash.swapPrompt) {
    // The prompt's choices, for the report; then out of it without touching the file.
    result.crash.prompt = s.lines.filter((l) => /\[O\]pen|\(E\)dit|\(R\)ecover|\(D\)elete|\(Q\)uit|\(A\)bort/.test(l)).map((l) => l.trim());
    // Recover, as the owner would: the swap file holds the unsaved line.
    await keys('r');
    const rec = await waitFor(/typed just before the crash/, 5000);
    result.crash.recoverShowsLine = rec.seen;
    ev.dump('after-recover', ['notes', rec.s]);
  }
}

result.diskAtEnd = fs.readFileSync(notesFile, 'utf8');
fs.writeFileSync(path.join(ev.dir, 'summary.json'), JSON.stringify(result, null, 1) + '\n');
console.log(JSON.stringify(result, null, 1));
await c.call({ op: 'holder-shutdown' }).catch(() => {});
await sleep(1000);
fs.rmSync(root, { recursive: true, force: true });
