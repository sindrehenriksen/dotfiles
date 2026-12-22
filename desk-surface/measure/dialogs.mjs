#!/usr/bin/env node
// The dialogs of the Claude Code installed now, captured and answered: one
// scratch session each for a Bash permission prompt, a file-write one and a
// question, at a stage's width and at a narrow card's. Each screen is kept
// as a fixture-shaped JSON file in the run's directory (the scratch root
// replaced by the fixtures' own), then answered through the server as a card
// is: a permission prompt denied, then the same one allowed, checked against
// the file being there; a question picked, checked against its tool result.
// Run it when a new version changes the wording, and copy the screens to
// test/fixtures.
//
//   node measure/dialogs.mjs [--out runs/<name>]
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs, evidence, connectServer, harness, scratchSession, sleep, toolCalls, finish } from './rig.mjs';

const opt = parseArgs(process.argv.slice(2), {});
// Short, and nothing of this machine's in it: the dialogs print it, wrapped.
const root = fs.mkdtempSync('/private/tmp/desk-surface-dialogs-');
const ev = evidence(opt.out || path.join(import.meta.dirname, '..', 'runs', `dialogs-${Date.now()}`));
const c = await connectServer(path.join(root, 'state'));
const h = harness(c);
let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
};

// Up by the session's hooks, which know a dialog whatever it looks like.
async function dialogUp(id, state) {
  for (let i = 0; i < 120; i++, await sleep(250)) {
    if ((await c.call({ op: 'cards' })).cards.find((x) => x.id === id)?.state !== state) continue;
    const r = await h.until(id, (_, s) => s.lines.some((l) => /❯ 1\. /.test(l)), 5000, 200);
    if (!r.timedOut) return h.read(id);
  }
  throw new Error(`${id}: no ${state} dialog`);
}

function capture(name, screen) {
  const { bells, out, ...kept } = screen;
  const neat = JSON.parse(JSON.stringify(kept).replaceAll(root, '/private/tmp/desk-surface-scratch/root1'));
  fs.writeFileSync(path.join(ev.dir, `${name}.json`), JSON.stringify(neat, null, 1) + '\n');
  ev.dump(name, ['screen', neat]);
}

const idle = (id) => h.until(id, (s) => s.state === 'idle' && !!s.vim, 60000);
const say = async (id, text) => {
  await idle(id);
  const r = await h.act(id, 'reply', { text });
  if (!r.ok) throw new Error(`${id}: ${r.reason}`);
};

async function permission(id, sess, size, name, prompt, file) {
  const there = () => fs.existsSync(path.join(sess.cwd, file));
  for (const choice of ['deny', 'allow']) {
    await say(id, prompt);
    const { screen, state } = await dialogUp(id, 'permission');
    if (choice === 'deny') capture(`${name}-${size}`, screen);
    const before = there();
    const r = await h.act(id, 'answer', { choice, question: state.dialog?.question });
    check(`${name} ${size}: ${choice}`, state.state === 'permission' && r.ok, `${state.state}; ${r.reason ?? state.dialog.question}`);
    if (!r.ok) return;
    const end = await idle(id);
    check(`${name} ${size}: ${choice}, the file ${choice === 'allow' ? 'made' : 'not made'}`, !before && there() === (choice === 'allow') && !end.timedOut);
  }
  check(`${name} ${size}: nothing allowed for good`, !fs.existsSync(path.join(sess.cwd, '.claude', 'settings.local.json')));
}

async function question(id, sess, size) {
  await say(id, 'Use the AskUserQuestion tool to ask me one question: which colour I prefer, with options red, green and blue. Then say the colour I picked.');
  const { screen, state } = await dialogUp(id, 'choice');
  capture(`question-${size}`, screen);
  const green = state.dialog?.options.find((o) => /green/i.test(o.label));
  const r = await h.act(id, 'pick', { option: green?.n ?? 2, question: state.dialog?.question });
  check(`question ${size}: picked`, state.state === 'choice' && r.ok, `${state.state}; ${r.reason ?? state.dialog.question}`);
  if (!r.ok) return;
  await idle(id);
  const got = toolCalls(sess.cwd).find((x) => x.name === 'AskUserQuestion')?.result?.text ?? '';
  check(`question ${size}: the answer reached the model`, /="?green/i.test(got), got.slice(0, 120));
}

// Forms a card does not answer: a digit there does not settle the dialog.
async function unanswered(id, name, prompt) {
  await say(id, prompt);
  const { screen, state } = await dialogUp(id, 'choice');
  capture(name, screen);
  const r = await h.act(id, 'pick', { option: 1, question: state.dialog?.question });
  check(`${name}: left to the terminal`, !r.ok, `${state.state}; ${r.reason ?? 'picked'}`);
}

const sizes = { wide: [120, 40], narrow: [58, 30] };
const cwds = [];
const run = async (id, size, fn) => {
  const sess = await scratchSession(h, root, id, ev);
  cwds.push(sess.cwd);
  await c.call({ op: 'resize', id, cols: sizes[size][0], rows: sizes[size][1] });
  await sleep(1000);
  await fn(sess);
};
const jobs = Object.keys(sizes).flatMap((size) => [
  run(`${size}-b`, size, (s) => permission(`${size}-b`, s, size, 'bash', 'Use the Bash tool to run exactly: touch probe.txt', 'probe.txt')),
  run(`${size}-w`, size, (s) => permission(`${size}-w`, s, size, 'write', 'Use the Write tool to create note.txt in this directory containing the single word harbour. No other tools.', 'note.txt')),
  run(`${size}-q`, size, (s) => question(`${size}-q`, s, size)),
]);
jobs.push(
  run('two', 'wide', () => unanswered('two', 'questions-two', 'Use the AskUserQuestion tool once, with two questions in the one call: which colour I prefer (red, green, blue), and which size (small, large).')),
  run('multi', 'wide', () => unanswered('multi', 'question-multi', 'Use the AskUserQuestion tool to ask me one question with multiSelect true: which colours I like, with options red, green and blue.')),
);
for (const r of await Promise.allSettled(jobs)) if (r.status === 'rejected') check('ran through', false, r.reason.message);
console.log(JSON.stringify(await finish(c, root, cwds)), ev.dir);
// Claude Code's own temp directory for each session.
for (const cwd of cwds) fs.rmSync(`/private/tmp/claude-${process.getuid()}/${cwd.replace(/[^a-zA-Z0-9]/g, '-')}`, { recursive: true, force: true });
c.close();
process.exit(failed ? 1 : 0);
