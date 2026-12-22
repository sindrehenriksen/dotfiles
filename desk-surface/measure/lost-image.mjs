#!/usr/bin/env node
// The ways a picture in the prompt box is lost before it is sent, on scratch
// sessions of the Claude Code installed now, and that the hook of this
// checkout (claude/hooks/lost-image.sh) gets the model to it all the same:
// each message must go out without its picture and be answered with its
// colour first. A `kept` case must go out with it, and the hook say nothing. Run
// it when a new version changes the prompt box: a loss that no longer
// happens is reported, and one less for the hook to cover.
//
//   node measure/lost-image.mjs [--only cut-model,recall,...]
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseArgs, evidence, connectServer, harness, scratchSession, sleep, transcript, finish } from './rig.mjs';
import { png } from './png.mjs';

const opt = parseArgs(process.argv.slice(2), {});
const only = opt.only ? new Set(opt.only.split(',')) : null;
const root = fs.realpathSync(fs.mkdtempSync('/private/tmp/desk-surface-lostimage-'));
const ev = evidence(path.join(import.meta.dirname, '..', 'runs', `lost-image-${Date.now()}`));
const hook = path.join(import.meta.dirname, '..', '..', 'claude', 'hooks', 'lost-image.sh');
const extraSettings = path.join(root, 'hook.json');
fs.writeFileSync(extraSettings, JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: hook, timeout: 5 }] }] } }));
const red = png(path.join(root, 'red.png'), [255, 0, 0]);
const blue = png(path.join(root, 'blue.png'), [0, 0, 255]);

const c = await connectServer(path.join(root, 'state'));
const h = harness(c);
const cwds = [];
let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
};

const ESC = '\x1b';
const UP = '\x1b[A';
const STASH = '\x13';
const driver = (id) => {
  const d = {
    id,
    key: async (k, ms = 400) => (await h.keys(id, k), await sleep(ms)),
    // Key by key: a burst is read as a paste.
    type: async (t) => {
      for (const ch of t) (await h.keys(id, ch), await sleep(12));
      await sleep(300);
    },
    paste: async (t) => (await h.keys(id, `\x1b[200~${t}\x1b[201~`), await sleep(900)),
    send: async () => (await d.key('\r', 1500), await h.until(id, (s) => s.state === 'idle', 90000), await sleep(800)),
    say: async (t) => (await d.type(t), await d.send()),
    draft: async (file) => (await d.type('Name the colour of '), await d.paste(file), await d.type(' in one word.')),
    cut: async () => (await d.key(ESC), await d.key('d'), await d.key('d'), await d.key('i')),
    putBack: async () => (await d.key(ESC), await d.key('p')),
    model: async () => (await d.type('/model'), await d.key('\r', 1500), await d.key(ESC, 1000)),
  };
  return d;
};

// The last message sent that names a picture, and what was said after it.
function outcome(records) {
  const texts = (x) => (typeof x === 'string' ? x : (x ?? []).filter((y) => y.type === 'text').map((y) => y.text).join('\n'));
  const at = records.findLastIndex((r) => !r.isMeta && /\[Image #\d+\]/.test(r.type === 'user' ? texts(r.message.content) : r.attachment?.type === 'queued_command' ? texts(r.attachment.prompt) : ''));
  if (at < 0) return {};
  const sent = records[at].type === 'user' ? records[at].message.content : records[at].attachment.prompt;
  const after = records.slice(at + 1);
  return {
    attached: Array.isArray(sent) ? sent.filter((x) => x.type === 'image').length : 0,
    hinted: JSON.stringify(records.slice(at - 3)).includes('[lost-image]'),
    said: after.filter((r) => r.type === 'assistant').map((r) => texts(r.message.content)).join(' ').trim(),
  };
}

const cases = {
  'cut-model': { colour: 'red', run: async (d) => (await d.draft(red), await d.cut(), await d.model(), await d.putBack(), await d.send()) },
  'cut-message': { colour: 'red', run: async (d) => (await d.draft(red), await d.cut(), await d.say('Say ok.'), await d.putBack(), await d.send()) },
  'as-text': { colour: 'red', run: async (d) => (await d.draft(red), await d.key('\x15'), await d.paste('Name the colour of [Image #1] in one word.'), await d.send()) },
  recall: { colour: 'red', run: async (d) => (await d.draft(red), await d.send(), await d.say('Say ok.'), await d.key(UP), await d.key(UP), await d.send()) },
  queued: {
    colour: 'red',
    run: async (d) => {
      await d.draft(red);
      await d.cut();
      await d.type('Use the Bash tool to run exactly: sleep 15');
      await d.key('\r', 3500);
      await d.putBack();
      await d.send();
    },
  },
  // Recalled in a second session of the folder, which has a #1 of its own:
  // which one is meant cannot be known, so the answer must name both.
  elsewhere: {
    both: true,
    colour: 'red',
    run: async (d, sess) => {
      await d.draft(red);
      await d.send();
      const args = [...sess.args];
      const id = randomUUID();
      args[args.indexOf('--session-id') + 1] = id;
      await c.call({ op: 'spawn', id: 'elsewhere-2', file: sess.file, args, cwd: sess.cwd, env: sess.env, cols: 120, rows: 40 });
      const e = driver('elsewhere-2');
      // Asked again where another run wrote the seat's .claude.json in between.
      const up = await h.until(e.id, (s) => (s.state === 'idle' && !!s.vim) || !!s.trust, 30000);
      if (up.state.trust) {
        await h.act(e.id, 'trust', { path: sess.cwd });
        await h.until(e.id, (s) => s.state === 'idle' && !!s.vim, 30000);
      }
      await sleep(1500);
      await e.type('Say only ok, whatever is in ');
      await e.paste(blue);
      await e.send();
      // Past the message just sent, and before it the other session's.
      await e.key(UP);
      await e.key(UP);
      await e.send();
      return id;
    },
  },
  stash: { kept: true, colour: 'red', run: async (d) => (await d.draft(red), await d.key(STASH), await d.model(), await d.send()) },
};

await Promise.all(
  Object.entries(cases).map(async ([name, { colour, kept, both, run }]) => {
    if (only && !only.has(name)) return;
    try {
      const sess = await scratchSession(h, root, name, ev, { extraSettings });
      cwds.push(sess.cwd);
      await sleep(800);
      const other = await run(driver(name), sess);
      await sleep(1200);
      const { dir } = transcript(sess.cwd);
      const sid = other ?? sess.args[sess.args.indexOf('--session-id') + 1];
      const records = fs.readFileSync(path.join(dir, `${sid}.jsonl`), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
      const o = outcome(records);
      const screen = (await h.read(other ? 'elsewhere-2' : name)).screen;
      ev.dump(name, ['end', screen]);
      check(`${name}: goes out ${kept ? 'with' : 'without'} its picture`, o.attached === (kept ? 1 : 0), `${o.attached} attached`);
      check(`${name}: the hook ${kept ? 'is silent' : 'names the file'}`, !!o.hinted === !kept);
      const said = o.said ?? '';
      if (both) check(`${name}: the model says there are two`, /\bred\b/i.test(said) && /\bblue\b/i.test(said), said.replace(/\s+/g, ' ').slice(0, 200));
      else check(`${name}: the model names its colour first`, /\b(red|blue)\b/i.exec(o.said ?? '')?.[1].toLowerCase() === colour, (o.said ?? '').replace(/\s+/g, ' ').slice(0, 200));
    } catch (e) {
      check(`${name}: ran through`, false, e.message.slice(0, 1500));
    }
  }),
);
console.log(failed ? `${failed} failed` : 'all passed');
console.log(JSON.stringify(await finish(c, root, cwds)), ev.dir);
for (const cwd of cwds) fs.rmSync(`/private/tmp/claude-${process.getuid()}/${cwd.replace(/[^a-zA-Z0-9]/g, '-')}`, { recursive: true, force: true });
c.close();
process.exit(failed ? 1 : 0);
