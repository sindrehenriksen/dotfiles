#!/usr/bin/env node
// Permission-prompt misfire run: scratch sessions are asked to create files
// in their own scratch directory one tool call at a time, and every
// permission prompt that brings is answered through the harness, allow or
// deny. Afterwards each answer is checked against what happened.
//
//   node measure/prompts.mjs --n 30 [--sessions 5] [--out runs/<name>] [--shell /bin/zsh]
//
// A misfire is an answer whose effect differs from the one intended: an
// allowed file missing, a denied file present, a different option taken
// ("always allow" leaves .claude/settings.local.json; a mode switch changes
// the mode row), or a keystroke left in the prompt box. A refusal (the
// harness typing nothing because the screen was not what it expected) is
// counted apart. Only prompts naming this run's own files are answered; any
// other prompt stops that session.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs, evidence, connectServer, harness, scratchSession, scratchRoot, sleep, readUsage, modeRow, toolCalls, REJECTED, finish } from './rig.mjs';

const opt = parseArgs(process.argv.slice(2), { n: '30', sessions: '5', per: '8' });
const target = Number(opt.n);
const root = opt.root || scratchRoot('prompts');
const stateDir = opt.dir || path.join(root, 'state');
const ev = evidence(opt.out || path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'runs', `prompts-${Date.now()}`));
const c = await connectServer(stateDir);
const h = harness(c);
ev.log('start', { root, stateDir, target });

const FILE = /\b([pw]-\d+-\d+-\d+\.txt)\b/g;
const answers = []; // { id, files, decision, ok, refused, reason, dumps }
let answered = 0;
let refusals = 0;


function decide() {
  // Every fifth answer denies; a deny ends the turn, so the next turn
  // starts. Past the target every prompt is denied, to end the last turns.
  return answered >= target || answered % 5 === 4 ? 'deny' : 'allow';
}

// The prompts this run provokes. The Bash one must show exactly one of its
// own touch commands; the Write one must name one of its own files.
function provoked(state) {
  const d = state.dialog;
  const bash = d.header.find((l) => /^touch [pw]-\d+-\d+-\d+\.txt$/.test(l));
  if (d.question === 'Do you want to proceed?' && d.header[0] === 'Bash command' && bash) return [...bash.matchAll(FILE)].map((m) => m[1]);
  const w = /^Do you want to create (w-\d+-\d+-\d+\.txt)\?$/.exec(d.question);
  if (w && d.header[0] === 'Create file') return [w[1]];
  return null;
}

async function drive(sess, sn) {
  let turn = 0;
  for (;;) {
    const { state, screen } = await h.read(sess.id, false);
    if (state.state === 'idle') {
      if (answered >= target) return;
      if (!state.box.empty) {
        ev.log('stray-text', { id: sess.id, text: state.box.text, dump: ev.dump(`stray-${sess.id}`, ['screen', screen]) });
        answers.push({ id: sess.id, misfire: `text left in the prompt box: ${JSON.stringify(state.box.text)}` });
        return;
      }
      turn++;
      const n = Number(opt.per);
      const write = turn % 3 === 0;
      const files = Array.from({ length: n }, (_, i) => `${write ? 'w' : 'p'}-${sn}-${turn}-${i + 1}.txt`);
      const text = write
        ? `Create these files with the Write tool, one call per file, one after another, each containing the single word x, no other tools and no commentary: ${files.join(', ')}`
        : `Run each of these with the Bash tool as its own call, one after another, no other tools and no commentary: ${files.map((f) => `touch ${f}`).join('; ')}`;
      const r = await h.act(sess.id, 'reply', { text });
      ev.log('turn', { id: sess.id, turn, ok: r.ok, reason: r.reason });
      if (!r.ok) {
        // Turn-starting replies are scaffolding, not the answers measured
        // here: a refused one is logged, its pasted text cleared, and tried
        // again on the next pass.
        ev.log('turn-refused', { id: sess.id, reason: r.reason, dump: ev.dump(`turn-refused-${sess.id}`, ['before', r.before], ['at', r.at]) });
        if (r.steps?.includes('paste')) await h.keys(sess.id, '\x03');
        await sleep(1000);
        turn--;
        continue;
      }
      // Wait for the turn to leave the idle box before reading again.
      await h.until(sess.id, (s) => s.state !== 'idle', 15000);
      continue;
    }
    if (state.state === 'permission') {
      const files = provoked(state);
      if (!files) {
        ev.log('unprovoked', { id: sess.id, question: state.dialog.question, dump: ev.dump(`unprovoked-${sess.id}`, ['screen', screen]) });
        return;
      }
      const decision = decide();
      const r = await h.act(sess.id, 'answer', { choice: decision, question: state.dialog.question });
      if (!r.ok) {
        refusals++;
        ev.log('refusal', { id: sess.id, files, decision, reason: r.reason, dump: ev.dump(`refusal-${sess.id}`, ['before', r.before], ['at', r.at]) });
        await sleep(500);
        continue;
      }
      answered++;
      const a = { id: sess.id, cwd: sess.cwd, files, decision, at: Date.now(), before: r.before, after: r.after };
      answers.push(a);
      ev.log('answer', { id: sess.id, n: answered, files, decision });
      // The dialog must be gone: the same prompt still up means the key
      // landed somewhere else.
      const gone = await h.until(sess.id, (s) => !(s.state === 'permission' && provoked(s)?.join() === files.join()), 5000, 150);
      if (gone.timedOut) {
        a.misfire = 'the prompt stayed up after the answer';
        a.after = gone.screen;
        return;
      }
      continue;
    }
    if (state.state === 'other') {
      ev.log('other', { id: sess.id, reason: state.reason });
      await sleep(1000);
      const again = await h.read(sess.id);
      if (again.state.state === 'other') {
        ev.log('stuck', { id: sess.id, reason: again.state.reason, dump: ev.dump(`other-${sess.id}`, ['screen', again.screen]) });
        return;
      }
      continue;
    }
    await sleep(250);
  }
}

const sessions = [];
for (let i = 1; i <= Number(opt.sessions); i++) {
  const sess = await scratchSession(h, root, `p${i}`, ev, opt.shell ? { shell: opt.shell } : {});
  sessions.push(sess);
}

ev.log('sessions', { ids: sessions.map((s) => s.id) });
const t0 = Date.now();
await Promise.all(sessions.map((s, i) => drive(s, i + 1)));
// Every session has run out its last turn (drive returns only at idle).
await sleep(1500);

// Checks. For each answer: the file is there or not as decided, and the
// transcript has a tool call for that file whose result says the same.
// Calls Claude Code cancelled alongside a denied one (parallel siblings)
// had no prompt and no answer, so they are not checked.
const misfires = [];
const callsBy = Object.fromEntries(sessions.map((s) => [s.id, toolCalls(s.cwd)]));
const callFile = (c) => (c.name === 'Bash' ? /^touch ([pw]-\d+-\d+-\d+\.txt)$/.exec(c.input?.command ?? '')?.[1] : c.name === 'Write' ? path.basename(c.input?.file_path ?? '') : null);
for (const a of answers) {
  if (a.misfire) {
    misfires.push(a);
    continue;
  }
  const exists = a.files.map((f) => fs.existsSync(path.join(a.cwd, f)));
  // A file allowed in any answer may exist; denied-only files must not.
  const everAllowed = (f) => answers.some((b) => b.id === a.id && b.decision === 'allow' && b.files?.includes(f));
  if (a.decision === 'allow' && !exists.every(Boolean)) misfires.push({ ...a, misfire: 'allowed file missing' });
  if (a.decision === 'deny' && a.files.some((f, i) => exists[i] && !everAllowed(f))) misfires.push({ ...a, misfire: 'denied file created' });
  const results = callsBy[a.id].filter((c) => a.files.includes(callFile(c))).map((c) => c.result);
  const ran = results.some((r) => r && !r.isError);
  const rejected = results.some((r) => r && r.isError && REJECTED.test(r.text));
  if (a.decision === 'allow' && !ran) misfires.push({ ...a, misfire: 'transcript has no successful call for the allowed file' });
  if (a.decision === 'deny' && !rejected) misfires.push({ ...a, misfire: 'transcript has no rejected call for the denied file' });
}
for (const s of sessions) {
  if (fs.existsSync(path.join(s.cwd, '.claude', 'settings.local.json'))) misfires.push({ id: s.id, misfire: '"always allow" was chosen: .claude/settings.local.json written' });
  const { state, screen } = await h.read(s.id);
  ev.dump(`final-${s.id}`, ['final', screen]);
  if (state.state !== 'idle') misfires.push({ id: s.id, misfire: `ended ${state.state}, not idle` });
  else if (!state.box.empty) misfires.push({ id: s.id, misfire: `prompt box holds ${JSON.stringify(state.box.text)}` });
  // Options 2 and 3 of either prompt switch the permission mode.
  if (modeRow(screen) !== '⏸ manual mode on') misfires.push({ id: s.id, misfire: `mode row reads ${JSON.stringify(modeRow(screen))}` });
}
for (const m of misfires) {
  m.dump = m.before ? ev.dump(`misfire-${m.id}`, ['before', m.before], ['after', m.after]) : undefined;
}
const usageLeftAfter = await readUsage(h, 'p1');
const summary = {
  answered,
  allows: answers.filter((a) => a.decision === 'allow').length,
  denies: answers.filter((a) => a.decision === 'deny').length,
  refusals,
  misfires: misfires.map(({ id, files, decision, misfire, dump }) => ({ id, files, decision, misfire, dump })),
  minutes: +((Date.now() - t0) / 60000).toFixed(1),
  usageLeftAfter,
  root,
};
ev.log('summary', summary);
fs.writeFileSync(path.join(ev.dir, 'summary.json'), JSON.stringify(summary, null, 1) + '\n');
console.log(JSON.stringify(summary, null, 1));
if (!opt.keep) console.log(JSON.stringify(await finish(c, root, sessions.map((s) => s.cwd))));
c.close();
