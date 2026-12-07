#!/usr/bin/env node
// Hook state against screen state, on scratch sessions put through the
// transitions a card shows: a plain reply, a permission prompt allowed and
// one denied, a question answered, and a long turn interrupted with Esc.
// The screen is sampled every 100 ms; the hooks carry their own times. For
// every screen transition it finds the hook transition to the same state
// and how far it led or lagged, and the reverse; and how much of the time
// the two agreed, and the card (hooks first, screen where no hook reports)
// agreed with the screen.
//
//   node measure/hooks.mjs [--out runs/<name>] [--rounds 2] [--n 2] [--shell /bin/zsh]
//   node measure/hooks.mjs --analyse runs/<name>     the analysis again, on a run's evidence
import fs from 'node:fs';
import path from 'node:path';
import { client, startServer } from '../lib/client.mjs';
import { hookState } from '../lib/claude.mjs';
import { parseArgs, evidence, harness, scratchSession, scratchRoot, sleep, finish } from './rig.mjs';

const opt = parseArgs(process.argv.slice(2), { rounds: '2', n: '2' });
if (opt.analyse) {
  console.log(JSON.stringify(analyse(path.resolve(opt.analyse)), null, 1));
  process.exit(0);
}
const root = scratchRoot('hooks');
const stateDir = path.join(root, 'state');
const ev = evidence(opt.out || path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'runs', `hooks-${Date.now()}`));
await startServer(stateDir);
const c = await client(stateDir);
const h = harness(c);
const ids = Array.from({ length: Number(opt.n) }, (_, i) => `h${i + 1}`);
const sess = {};
for (const id of ids) sess[id] = await scratchSession(h, root, id, ev, opt.shell ? { shell: opt.shell } : {});

// Sampling: the screen's state and the card's, every 100 ms.
const screenLog = Object.fromEntries(ids.map((id) => [id, []]));
const cardLog = Object.fromEntries(ids.map((id) => [id, []]));
let sampling = true;
const sampler = (async () => {
  while (sampling) {
    const t = Date.now();
    for (const id of ids) {
      const r = await c.call({ op: 'screen', id }).catch(() => null);
      if (r) screenLog[id].push({ t, state: r.state.state });
    }
    const cards = await c.call({ op: 'cards' }).catch(() => null);
    for (const card of cards?.cards ?? []) if (cardLog[card.id]) cardLog[card.id].push({ t, state: card.state, from: card.from });
    await sleep(Math.max(0, 100 - (Date.now() - t)));
  }
})();

const until = (id, pred, ms = 90000) => h.until(id, pred, ms, 100);
const settleIdle = async (id) => {
  await until(id, (s) => s.state === 'idle');
  await sleep(1500);
};
const steps = [];
async function step(id, name, fn) {
  const t0 = Date.now();
  let ok = true;
  let note;
  try {
    note = await fn();
  } catch (e) {
    ok = false;
    note = e.message;
  }
  steps.push({ id, name, ok, note, t0, ms: Date.now() - t0 });
  ev.log('step', steps.at(-1));
}

async function scenario(id, round) {
  await step(id, 'reply', async () => {
    await h.act(id, 'reply', { text: `In one sentence, say what round ${round} of a regatta is. No tools.` });
    await settleIdle(id);
  });
  await step(id, 'permission-allow', async () => {
    await h.act(id, 'reply', { text: `Use the Bash tool to run exactly: touch allow-${round}.txt` });
    const p = await until(id, (s) => s.state === 'permission');
    if (p.timedOut) throw new Error('no permission prompt');
    await sleep(1000);
    const r = await h.act(id, 'answer', { choice: 'allow', question: p.state.dialog.question });
    if (!r.ok) throw new Error(`answer refused: ${r.reason}`);
    await settleIdle(id);
  });
  await step(id, 'permission-deny', async () => {
    await h.act(id, 'reply', { text: `Use the Bash tool to run exactly: touch deny-${round}.txt` });
    const p = await until(id, (s) => s.state === 'permission');
    if (p.timedOut) throw new Error('no permission prompt');
    await sleep(1000);
    const r = await h.act(id, 'answer', { choice: 'deny', question: p.state.dialog.question });
    if (!r.ok) throw new Error(`answer refused: ${r.reason}`);
    await settleIdle(id);
  });
  await step(id, 'question', async () => {
    await h.act(id, 'reply', { text: 'Use the AskUserQuestion tool once to ask me which sail colour I prefer, with exactly three options: White, Red, Blue. Then reply in one sentence.' });
    const p = await until(id, (s) => s.state === 'choice');
    if (p.timedOut) throw new Error('no choice dialog');
    await sleep(1000);
    const r = await h.act(id, 'pick', { option: 1, question: p.state.dialog.question });
    if (!r.ok) throw new Error(`pick refused: ${r.reason}`);
    await settleIdle(id);
  });
  await step(id, 'interrupt', async () => {
    await h.act(id, 'reply', { text: 'Write a 1500-word story about a night regatta. No tools.' });
    await until(id, (s) => s.state === 'working');
    await sleep(3000);
    await h.keys(id, '\x1b');
    await settleIdle(id);
  });
}

for (let round = 1; round <= Number(opt.rounds); round++) await Promise.all(ids.map((id) => scenario(id, round)));


await sleep(2000);
sampling = false;
await sampler;
fs.cpSync(path.join(stateDir, 'hooks'), path.join(ev.dir, 'hooks'), { recursive: true });
fs.copyFileSync(path.join(stateDir, 'events.log'), path.join(ev.dir, 'server-events.log'));
fs.writeFileSync(path.join(ev.dir, 'screen.json'), JSON.stringify(screenLog));
fs.writeFileSync(path.join(ev.dir, 'cards.json'), JSON.stringify(cardLog));
fs.writeFileSync(path.join(ev.dir, 'steps.json'), JSON.stringify(steps));
// The seat's own hooks ran beside the desk's: the session recorder's files.
const recorded = fs.existsSync(path.join(root, '.state', 'session-events')) ? fs.readdirSync(path.join(root, '.state', 'session-events')).length : 0;
const report = { root, shell: opt.shell ?? null, sessions: ids.length, seatRecorderFiles: recorded, ...analyse(ev.dir) };
fs.writeFileSync(path.join(ev.dir, 'summary.json'), JSON.stringify(report, null, 1) + '\n');
console.log(JSON.stringify(report, null, 1));
console.log(JSON.stringify(await finish(c, root, ids.map((id) => sess[id].cwd))));
c.close();

// Analysis, from a run's evidence: screen.json and cards.json (samples),
// hooks/<id>.ndjson, steps.json.
function analyse(dir) {
  const KNOWN = new Set(['idle', 'working', 'permission', 'choice']);
  // A hook and a screen transition to the same state within this long
  // count as one change seen twice.
  const WINDOW = 3000;
  const screenLog = JSON.parse(fs.readFileSync(path.join(dir, 'screen.json'), 'utf8'));
  const cardLog = JSON.parse(fs.readFileSync(path.join(dir, 'cards.json'), 'utf8'));
  const steps = JSON.parse(fs.readFileSync(path.join(dir, 'steps.json'), 'utf8'));
  const transitions = (log) => {
    const out = [];
    for (const x of log) if (KNOWN.has(x.state) && out.at(-1)?.state !== x.state) out.push(x);
    return out;
  };
  const at = (timeline, t) => {
    let s = null;
    for (const x of timeline) {
      if (x.t > t) break;
      s = x.state;
    }
    return s;
  };
  const stepAt = (id, t) => steps.filter((x) => x.id === id && x.t0 <= t).at(-1)?.name ?? 'start';
  const q = (xs, p) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(p * xs.length))];
  const lead = {};
  const missed = {};
  const extra = {};
  const events = {};
  const wrong = {};
  let screenTransitions = 0;
  let hookSamples = [0, 0];
  let cardSamples = [0, 0];
  for (const id of Object.keys(screenLog)) {
    const rows = fs.readFileSync(path.join(dir, 'hooks', `${id}.ndjson`), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    for (const r of rows) {
      const k = r.ev + (r.type ? `:${r.type}` : '');
      events[k] = (events[k] || 0) + 1;
    }
    const hooks = [];
    for (const r of rows) {
      const state = hookState(r);
      if (state && state !== 'exited' && hooks.at(-1)?.state !== state) hooks.push({ t: r.t, state, ev: r.ev });
    }
    const screen = transitions(screenLog[id]).slice(1);
    const used = new Set();
    for (const s of screen) {
      screenTransitions++;
      let best = -1;
      hooks.forEach((x, i) => {
        if (x.state === s.state && !used.has(i) && Math.abs(x.t - s.t) <= WINDOW && (best < 0 || Math.abs(x.t - s.t) < Math.abs(hooks[best].t - s.t))) best = i;
      });
      if (best < 0) {
        const k = `${s.state} during ${stepAt(id, s.t)}`;
        missed[k] = (missed[k] || 0) + 1;
        continue;
      }
      used.add(best);
      (lead[s.state] ??= []).push(hooks[best].t - s.t);
    }
    hooks.forEach((x, i) => {
      if (used.has(i) || x.t < screenLog[id][0].t) return;
      const k = `${x.state} (${x.ev}) during ${stepAt(id, x.t)}`;
      extra[k] = (extra[k] || 0) + 1;
    });
    for (const smp of screenLog[id]) {
      if (!KNOWN.has(smp.state)) continue;
      const hs = at(hooks, smp.t);
      if (!hs) continue;
      hookSamples[1]++;
      if (hs === smp.state) hookSamples[0]++;
    }
    // The card against the screen: time spent showing another state, by
    // which pair, from samples 100 ms apart.
    for (const smp of cardLog[id]) {
      const ss = at(screenLog[id], smp.t);
      if (!KNOWN.has(ss) || !KNOWN.has(smp.state)) continue;
      cardSamples[1]++;
      if (ss === smp.state) cardSamples[0]++;
      else {
        const k = `card ${smp.state} / screen ${ss} during ${stepAt(id, smp.t)}`;
        wrong[k] = +((wrong[k] || 0) + 0.1).toFixed(1);
      }
    }
  }
  const matched = Object.values(lead).reduce((n, xs) => n + xs.length, 0);
  return {
    steps: steps.length,
    failedSteps: steps.filter((x) => !x.ok).map(({ id, name, note }) => ({ id, name, note })),
    screenTransitions,
    reportedByHook: matched,
    hookLeadMs: Object.fromEntries(Object.entries(lead).map(([state, xs]) => [state, { n: xs.length, median: q(xs, 0.5), p10: q(xs, 0.1), p90: q(xs, 0.9), min: Math.min(...xs), max: Math.max(...xs) }])),
    noHookFor: missed,
    hookWithoutScreen: extra,
    agreeShare: { hookAlone: +(hookSamples[0] / hookSamples[1]).toFixed(3), card: +(cardSamples[0] / cardSamples[1]).toFixed(3), samples: cardSamples[1] },
    cardWrongSeconds: wrong,
    events,
  };
}
