#!/usr/bin/env node
// Key arrival, with synthetic presses: opens the window over a state dir that
// already has sessions (desk-scratch.mjs), then has Hammerspoon post each
// chord as a system key event, the way its modifier taps post Ctrl+Tab, and
// reads the window's key log to see which arrived and what they did.
//
//   node measure/keys.mjs --dir D [--out runs/<name>] [--only swap,Opt,tap]
//
// --only runs the checks whose names contain one of the given words. The
// window never takes focus: the run waits (up to a minute) for someone to
// click into it, and each post is guarded besides: Hammerspoon sends it only
// while the window's app is frontmost, and reports a skip otherwise, so no
// press can land in another app. Real presses on the owner's keyboard are a
// separate check: open the window with --log-keys and press them.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { SLOTS, NOTES_KEY } from '../lib/keys.mjs';
import { parseArgs, sleep } from './rig.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const electron = createRequire(import.meta.url)('electron');
const opt = parseArgs(process.argv.slice(2), {});
if (!opt.dir) {
  console.error('--dir is required');
  process.exit(2);
}
const out = path.resolve(opt.out || path.join(here, '..', 'runs', `keys-${Date.now()}`));
fs.mkdirSync(out, { recursive: true });
const log = path.join(out, 'keys.ndjson');
const pidFile = path.join(out, 'pid');
fs.rmSync(log, { force: true });

// macOS virtual key codes of the US-named positions.
const VK = { Digit2: 19, Digit3: 20, Digit4: 21, Digit5: 23, Digit6: 22, Digit7: 26, Digit8: 28, Digit9: 25, Digit0: 29, Minus: 27, Tab: 48, KeyM: 46 };

const app = spawn(electron, [path.join(here, '..', 'app', 'main.mjs'), '--dir', opt.dir, '--log-keys', log, '--pid-file', pidFile], { stdio: 'ignore' });
for (let i = 0; i < 100 && !fs.existsSync(pidFile); i++) await sleep(100);
const pid = Number(fs.readFileSync(pidFile, 'utf8'));

function hs(lua) {
  return execFileSync('hs', ['-c', lua], { encoding: 'utf8' }).trim();
}
const luaMods = (mods) => `{${mods.map((m) => `"${m}"`).join(',')}}`;
function stroke(mods, code) {
  return hs(`local f = hs.application.frontmostApplication()
if f and f:pid() == ${pid} then hs.eventtap.keyStroke(${luaMods(mods)}, ${VK[code]}, 0) return "sent" end
return "skipped: frontmost is " .. (f and f:name() or "nothing")`);
}
// A lone Left Ctrl or Left Shift press and release, as flag changes: the
// modifier tap in the Hammerspoon config turns it into Ctrl+Tab or
// Ctrl+Shift+Tab, so this exercises the owner's whole tap path.
function tap(mod) {
  return hs(`local f = hs.application.frontmostApplication()
if not (f and f:pid() == ${pid}) then return "skipped: frontmost is " .. (f and f:name() or "nothing") end
hs.eventtap.event.newKeyEvent("${mod}", true):post()
hs.timer.usleep(40000)
hs.eventtap.event.newKeyEvent("${mod}", false):post()
return "sent"`);
}

const frontmost = () => hs(`local f = hs.application.frontmostApplication() return tostring(f and f:pid())`) === String(pid);
console.error('click into the Desk window to start; waiting up to a minute');
for (let i = 0; i < 120 && !frontmost(); i++) await sleep(500);
await sleep(500);

const lines = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const results = [];
const only = opt.only?.split(',');
async function check(name, send, want) {
  if (only && !only.some((w) => name.includes(w))) return;
  const before = lines().length;
  const sent = send();
  await sleep(700);
  const got = lines().slice(before).filter((l) => l.type === 'keyDown');
  const hit = got.find((l) => l.code === want.code && !!l.control === !!want.control && !!l.alt === !!want.alt && !!l.shift === !!want.shift && !!l.meta === !!want.meta);
  results.push({ name, sent, arrived: !!hit, action: hit?.action ?? null, stageAfter: hit?.stage ?? null, seen: got.map((l) => l.chord) });
}

for (const s of SLOTS) await check(`Ctrl+${s.symbol} (slot ${s.slot})`, () => stroke(['ctrl'], s.code), { code: s.code, control: true });
await check(`Ctrl+${NOTES_KEY.symbol} (the notes)`, () => stroke(['ctrl'], NOTES_KEY.code), { code: NOTES_KEY.code, control: true });
await check('Ctrl+Tab', () => stroke(['ctrl'], 'Tab'), { code: 'Tab', control: true });
await check('Ctrl+Shift+Tab', () => stroke(['ctrl', 'shift'], 'Tab'), { code: 'Tab', control: true, shift: true });
// Ctrl+( first, so the session in place 1 is the one moved, and back.
await check('Ctrl+( (stage 1 to move it)', () => stroke(['ctrl'], 'Digit5'), { code: 'Digit5', control: true });
await check('Cmd+m (move, first)', () => stroke(['cmd'], 'KeyM'), { code: 'KeyM', meta: true });
await check(') (move to place 2)', () => stroke([], 'Digit8'), { code: 'Digit8' });
await check('Cmd+m (move back, first)', () => stroke(['cmd'], 'KeyM'), { code: 'KeyM', meta: true });
await check('( (move back to place 1)', () => stroke([], 'Digit5'), { code: 'Digit5' });
await check('Opt+} (open card 3)', () => stroke(['alt'], 'Digit4'), { code: 'Digit4', alt: true });
await check('Opt+} (close card 3)', () => stroke(['alt'], 'Digit4'), { code: 'Digit4', alt: true });
await sleep(400);
await check('Left Ctrl tap (Hammerspoon → Ctrl+Tab)', () => tap('ctrl'), { code: 'Tab', control: true });
await sleep(400);
await check('Left Shift tap (Hammerspoon → Ctrl+Shift+Tab)', () => tap('shift'), { code: 'Tab', control: true, shift: true });

// The desk after the run, from the last logged press.
const last = lines().at(-1);
app.kill();
const summary = {
  arrived: results.filter((r) => r.arrived).length,
  of: results.length,
  skipped: results.filter((r) => r.sent !== 'sent').length,
  results,
  deskAfter: last ? { stage: last.stage, slots: last.slots } : null,
};
fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary, null, 1));
console.log(JSON.stringify(summary, null, 1));
