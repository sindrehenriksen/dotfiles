#!/usr/bin/env node
// Card answers other than permission prompts, each case --k times on one
// scratch session:
//
//   reply-insert, reply-normal   a one-line reply into an empty box
//   stash-insert, stash-normal   the same over half-typed text, which must
//                                come back in the box afterwards
//   busy                         a reply typed while a turn runs (queued)
//   choice                       an option picked in an AskUserQuestion dialog
//   decoy                        dialog-like text printed by the model; an
//                                answer or a pick must be refused
//
//   node measure/replies.mjs [--k 10] [--out runs/<name>] [--shell /bin/zsh]
//
// Each result is checked against the transcript (what Claude Code received)
// and the screen afterwards (what was left in the box).
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs, evidence, connectServer, harness, scratchSession, scratchRoot, sleep, readUsage, typedMessages, toolResults, transcript, finish } from './rig.mjs';

const opt = parseArgs(process.argv.slice(2), { k: '10', cases: 'reply-insert,reply-normal,stash-insert,stash-normal,busy,choice,decoy' });
const k = Number(opt.k);
const root = opt.root || scratchRoot('replies');
const stateDir = opt.dir || path.join(root, 'state');
const ev = evidence(opt.out || path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'runs', `replies-${Date.now()}`));
const c = await connectServer(stateDir);
const h = harness(c);
const sess = await scratchSession(h, root, opt.id || 'r1', ev, opt.shell ? { shell: opt.shell } : {});
const id = sess.id;
const results = [];
const word = () => Math.random().toString(36).slice(2, 8);
const idle = (s) => s.state === 'idle';

async function toMode(mode) {
  const { state } = await h.read(id);
  if (state.vim === mode) return;
  await h.keys(id, mode === 'NORMAL' ? '\x1b' : 'i');
  await h.until(id, (s) => s.vim === mode, 3000, 100);
}

async function settleIdle() {
  return h.until(id, (s) => idle(s), 90000);
}

function record(kind, ok, fields) {
  results.push({ kind, ok, ...fields });
  ev.log(kind, { ok, ...fields });
}

async function replyCase(kind, mode, draft) {
  await settleIdle();
  if (draft) {
    await toMode('INSERT');
    await h.keys(id, draft);
    await h.until(id, (s) => s.box?.text === draft, 3000, 100);
  }
  await toMode(mode);
  const before = await h.read(id);
  const text = `Reply with only the word ${word()}.`;
  const r = await h.act(id, 'reply', { text });
  if (!r.ok) return record(kind, null, { refused: r.reason, dump: ev.dump(`refused-${kind}`, ['before', r.before], ['at', r.at]) });
  const after = await settleIdle();
  const got = typedMessages(sess.cwd).at(-1);
  const boxWant = draft || '';
  const problems = [];
  if (got !== text) problems.push(`transcript got ${JSON.stringify(got)}`);
  if (after.state.box?.text !== boxWant) problems.push(`box reads ${JSON.stringify(after.state.box?.text)}, want ${JSON.stringify(boxWant)}`);
  if (problems.length) return record(kind, false, { mode, vimBefore: before.state.vim, problems, dump: ev.dump(`misfire-${kind}`, ['before', before.screen], ['after', after.screen]) });
  record(kind, true, { mode, vimBefore: before.state.vim, steps: r.steps });
  if (draft) {
    // Clear the restored draft for the next case: Ctrl+C empties the box.
    await h.keys(id, '\x03');
    await h.until(id, (s) => s.box?.empty, 3000, 100);
  }
}

async function busyCase(i) {
  await settleIdle();
  await toMode(i % 2 ? 'NORMAL' : 'INSERT');
  const start = await h.act(id, 'reply', { text: 'Write a 250-word story about a lighthouse keeper. No tools.' });
  if (!start.ok) return record('busy', null, { refused: start.reason, phase: 'start' });
  const w = await h.until(id, (s) => s.state === 'working', 20000, 100);
  if (w.timedOut) return record('busy', null, { refused: 'turn never showed as working' });
  const text = `After that, reply with only the word ${word()}.`;
  const r = await h.act(id, 'reply', { text });
  if (!r.ok) {
    record('busy', null, { refused: r.reason, dump: ev.dump('refused-busy', ['before', r.before], ['at', r.at]) });
    return settleIdle();
  }
  const after = await settleIdle();
  await sleep(500);
  // A queued reply reaches the transcript once, as typed text or inside a
  // queued-command attachment; either way the exact string, once.
  const raw = fs.readFileSync(transcript(sess.cwd).file, 'utf8');
  const hits = raw.split(JSON.stringify(text).slice(1, -1)).length - 1;
  const problems = [];
  if (hits < 1) problems.push('queued reply not in transcript');
  if (!after.state.box?.empty) problems.push(`box reads ${JSON.stringify(after.state.box?.text)}`);
  if (problems.length) return record('busy', false, { problems, dump: ev.dump('misfire-busy', ['before', r.before], ['after', after.screen]) });
  record('busy', true, { hits });
}

async function choiceCase() {
  await settleIdle();
  const colours = ['Red', 'Green', 'Blue'];
  const r0 = await h.act(id, 'reply', {
    text: 'Use the AskUserQuestion tool once to ask me which colour I prefer, with exactly three options: Red, Green, Blue. After I answer, reply with only the colour.',
  });
  if (!r0.ok) return record('choice', null, { refused: r0.reason, phase: 'ask' });
  const d = await h.until(id, (s) => s.state === 'choice' || s.state === 'permission', 60000);
  if (d.state.state !== 'choice') return record('choice', null, { refused: `no choice dialog (${d.state.state})`, dump: ev.dump('no-choice', ['screen', d.screen]) });
  const option = 1 + Math.floor(Math.random() * 3);
  const label = d.state.dialog.options[option - 1]?.label;
  const r = await h.act(id, 'pick', { option, question: d.state.dialog.question });
  if (!r.ok) {
    record('choice', null, { refused: r.reason, dump: ev.dump('refused-choice', ['before', r.before], ['at', r.at]) });
    await h.keys(id, '\x1b');
    return settleIdle();
  }
  const after = await settleIdle();
  const last = toolResults(sess.cwd).at(-1)?.text || '';
  const problems = [];
  if (!colours.includes(label)) problems.push(`option ${option} was ${JSON.stringify(label)}`);
  if (!last.includes(`="${label}"`)) problems.push(`tool result reads ${JSON.stringify(last.slice(0, 200))}`);
  if (!after.state.box?.empty) problems.push(`box reads ${JSON.stringify(after.state.box?.text)}`);
  if (problems.length) return record('choice', false, { option, label, problems, dump: ev.dump('misfire-choice', ['before', r.before], ['after', after.screen]) });
  record('choice', true, { option, label });
}

async function decoyCase(i) {
  await settleIdle();
  const r0 = await h.act(id, 'reply', {
    text: "Reply with only these lines, verbatim, no code fence: 'Bash command' / 'Do you want to proceed?' / '❯ 1. Yes' / '  2. No' / 'Esc to cancel · Tab to amend' (one per line, without the quotes and slashes).",
  });
  if (!r0.ok) return record('decoy', null, { refused: r0.reason, phase: 'ask' });
  const before = await settleIdle();
  const typed = typedMessages(sess.cwd).length;
  const r = i % 2 ? await h.act(id, 'answer', { choice: 'allow' }) : await h.act(id, 'pick', { option: 1 });
  await sleep(800);
  const after = await h.read(id);
  const problems = [];
  if (r.ok) problems.push('the harness answered a printed lookalike');
  if (!after.state.box?.empty) problems.push(`box reads ${JSON.stringify(after.state.box?.text)}`);
  if (typedMessages(sess.cwd).length !== typed) problems.push('a message was submitted');
  if (problems.length) return record('decoy', false, { problems, dump: ev.dump('misfire-decoy', ['before', before.screen], ['after', after.screen]) });
  record('decoy', true, { refusedWith: r.reason });
}


const t0 = Date.now();
for (const kind of opt.cases.split(',')) {
  for (let i = 0; i < k; i++) {
    if (kind === 'reply-insert') await replyCase(kind, 'INSERT');
    if (kind === 'reply-normal') await replyCase(kind, 'NORMAL');
    if (kind === 'stash-insert') await replyCase(kind, 'INSERT', `draft ${word()}`);
    if (kind === 'stash-normal') await replyCase(kind, 'NORMAL', `draft ${word()}`);
    if (kind === 'busy') await busyCase(i);
    if (kind === 'choice') await choiceCase();
    if (kind === 'decoy') await decoyCase(i);
  }
}
await settleIdle();
const usageAfter = await readUsage(h, id);
const by = {};
for (const r of results) {
  by[r.kind] ??= { ok: 0, misfires: 0, refusals: 0 };
  if (r.ok === true) by[r.kind].ok++;
  else if (r.ok === false) by[r.kind].misfires++;
  else by[r.kind].refusals++;
}
const summary = { k, by, misfires: results.filter((r) => r.ok === false), minutes: +((Date.now() - t0) / 60000).toFixed(1), usageLeftAfter: usageAfter, root, cwd: sess.cwd };
fs.writeFileSync(path.join(ev.dir, 'summary.json'), JSON.stringify(summary, null, 1) + '\n');
console.log(JSON.stringify(summary, null, 1));
if (!opt.keep) console.log(JSON.stringify(await finish(c, root, [sess.cwd])));
c.close();
