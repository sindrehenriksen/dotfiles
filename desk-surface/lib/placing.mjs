// Places a message as a draft in Slack or Gmail: the one way the desk does.
// The server takes it from a connection that said it is a window (op
// `message-place`), which stops a mistake and not a program of the same user
// that says so too. One headless Claude Code run, whose mod (draft-mod/)
// makes a single connector call with no model turn.
//
// Two layers keep it to the text the owner read. The call is built from the
// message's file, and claude/desk-lib/deny-unlisted-tool.sh refuses it
// unless it equals, to the last space, the call built from what the window
// showed. And only the two draft tools exist here: sending needs its own
// confirmation, so it is not one of these (`DRAFT`).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { current, webLink } from './messages.mjs';
import { mailBody } from './signature.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOOK = path.join(root, '..', 'claude', 'desk-lib', 'deny-unlisted-tool.sh');
const MOD = path.join(root, 'draft-mod');
// A run takes 4 to 6 seconds.
const RUN_MS = 45000;
const KILL_MS = 3000;

const DRAFT = {
  slack: { server: 'claude.ai Slack', tool: 'slack_send_message_draft' },
  mail: { server: 'claude.ai Gmail', tool: 'create_draft' },
};
export const NAME = { slack: 'Slack', mail: 'Gmail' };

export function callFor(m, signature = null) {
  const v = current(m);
  const input =
    m.via === 'slack'
      ? { channel_id: (m.channel ?? m.person).id, message: v.text, ...(m.thread ? { thread_ts: m.thread } : {}) }
      : {
          to: v.to.map((x) => x.address),
          ...(v.cc.length ? { cc: v.cc.map((x) => x.address) } : {}),
          subject: v.subject,
          ...mailBody(v.text, signature),
          ...(m.reply_to ? { replyToMessageId: m.reply_to } : {}),
        };
  return { ...DRAFT[m.via], input };
}

const hookName = ({ server, tool }) => `mcp__${server.replace(/[^A-Za-z0-9_-]/g, '_')}__${tool}`;
const quote = (s) => `'${s.replace(/'/g, `'\\''`)}'`;
export const hookSettings = (call, pinned, hook = HOOK) => ({
  hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: `${quote(hook)} --pinned ${quote(pinned)} ${quote(hookName(call))}`, timeout: 10, onFailure: 'block' }] }] },
});

// The connectors' own words for a refusal, which are one whatever carries
// them. `next`: another account may be connected.
const CODES = [
  [/\battached_draft_exists\b/, () => ({ why: 'Slack holds one draft per channel, and there is one there already. Send or delete it in Slack, then place this one.' })],
  [/\bnot_in_channel\b/, () => ({ why: 'You are not a member of that channel.' })],
  [/\bchannel_not_found\b/, () => ({ why: 'Slack does not find that channel.' })],
  [/\bfailed_to_create_draft\b/, () => ({ why: 'Slack could not make the draft, and gave no reason.' })],
  [/\b(invalid_auth|token_expired|token_revoked)\b/, (n) => ({ why: `No Claude account here is connected to ${n}.`, next: true })],
];
// Words that say so only in an answer that is an error.
const ERRORS = [
  ...CODES,
  [/no connected MCP tool|not connected|needs[- ]auth|unauthori[sz]ed|\b401\b/i, (n) => ({ why: `No Claude account here is connected to ${n}.`, next: true })],
  [/pinned set/, () => ({ why: 'The text was not exactly the one you were shown, so it was stopped. Open the message again.' })],
  [/desk deny-hook/, () => ({ why: 'The desk\'s own check stopped the call before it was made.' })],
  [/invalid[ _](argument|to|cc|recipient|address)\b/i, (n) => ({ why: `${n} did not take an address or another field of it.` })],
  [/den(y|ied)|refused/i, () => ({ why: 'Claude Code refused the call.' })],
];
const UNCLEAR = /tim(ed?|e)[ -]?out|ECONN|socket|network|connection (closed|lost|reset)|aborted|\b50\d\b/i;

// What came of a run: { state: 'placed', link }, { state: 'failed', why,
// next } (not placed) or { state: 'unknown' }. Placed only on an answer that
// names the draft, failed only on a refusal it knows or when the call was
// never made.
export function outcome({ started, result }, via) {
  if (!result || (!started && result.threw != null)) {
    const known = result && ERRORS.find(([re]) => re.test(result.threw));
    if (known) return { state: 'failed', ...known[1](NAME[via]) };
    return started ? { state: 'unknown' } : { state: 'failed', why: `Claude Code ended before it reached ${NAME[via]}, so nothing was placed.` };
  }
  const said = String(result.threw ?? result.text ?? '');
  const isError = result.threw != null || !!result.isError;
  const draft = isError ? null : draftIn(said, via);
  if (draft) return { state: 'placed', link: draft.link };
  const code = CODES.find(([re]) => re.test(said));
  if (!code && (!isError || UNCLEAR.test(said))) return { state: 'unknown' };
  const known = code ?? ERRORS.find(([re]) => re.test(said));
  return known ? { state: 'failed', ...known[1](NAME[via]) } : { state: 'unknown' };
}

// The draft an answer names, as { link } (null when that is not one to open),
// or null: Slack's `channel_link` or `draft_id`, Gmail's `id` or `viewUrl`,
// or an answer that is a channel's link and no more.
function draftIn(text, via) {
  const [keys, link, host] = via === 'slack' ? [['channel_link', 'draft_id'], 'channel_link', /(^|\.)slack\.com$/] : [['id', 'viewUrl'], 'viewUrl', /^mail\.google\.com$/];
  const own = (url) => (typeof url === 'string' && webLink(url) && host.test(new URL(url).hostname) ? url : null);
  let answer;
  try {
    answer = JSON.parse(text);
  } catch {
    const url = own(text.trim());
    return via === 'slack' && url && /^\/(client|archives)\//.test(new URL(url).pathname) ? { link: url } : null;
  }
  if (!answer || typeof answer !== 'object' || answer.error || answer.ok === false) return null;
  return keys.some((k) => typeof answer[k] === 'string' && answer[k]) ? { link: own(answer[link]) } : null;
}

const fromFile = (at, name) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(at, name), 'utf8'));
  } catch {
    return null;
  }
};
const readRun = (at) => ({ started: fs.existsSync(path.join(at, 'started')), result: fromFile(at, 'result.json') });
const RUN = /^[a-z0-9]{8,32}$/;
const runDir = (dir, run) => {
  if (!RUN.test(run ?? '')) throw new Error('that is not the id of a run');
  return path.join(dir, 'placing', run);
};

// The account's config dir as Claude Code finds its login: the default one
// is found by the variable not being set.
function environment(seat, at, env) {
  const out = { ...env, MCP_CONNECTION_NONBLOCKING: 'false', DESK_DRAFT_DIR: at };
  for (const k of Object.keys(out)) if (/^(CLAUDECODE|CLAUDE_CODE_|DESK_SURFACE_)/.test(k)) delete out[k];
  if (seat === path.join(os.homedir(), '.claude')) delete out.CLAUDE_CONFIG_DIR;
  else out.CLAUDE_CONFIG_DIR = seat;
  return out;
}

function once({ dir, run, call, shown, seat, bin, env, runMs }) {
  const at = runDir(dir, run);
  fs.rmSync(at, { recursive: true, force: true });
  fs.mkdirSync(at, { recursive: true, mode: 0o700 });
  const put = (name, body) => (fs.writeFileSync(path.join(at, name), JSON.stringify(body), { mode: 0o600 }), path.join(at, name));
  put('call.json', call);
  put('seat.json', seat);
  const settings = put('settings.json', hookSettings(call, put('pinned.json', [shown.input])));
  const args = ['-p', `/desk-draft ${run}`, '--plugin-dir', MOD, '--setting-sources', 'project', '--settings', settings, '--tools', '', '--permission-mode', 'dontAsk', '--no-session-persistence', '--model', 'haiku'];
  return new Promise((resolve) => {
    // Its answer is a file, so one that outlives this server is still read
    // (`settle`).
    const child = spawn(bin, args, { cwd: path.join(dir, 'placing'), env: environment(seat, path.join(dir, 'placing'), env), stdio: 'ignore' });
    const timers = [setTimeout(() => child.kill('SIGTERM'), runMs), setTimeout(() => child.kill('SIGKILL'), runMs + KILL_MS)];
    const done = () => (timers.forEach(clearTimeout), resolve(readRun(at)));
    child.on('error', done);
    child.on('exit', done);
  });
}

// Places it: `call` from the message's file, `shown` from what the owner was
// shown. One account after the other only while the one before was certainly
// not connected. Never tried again by itself. The outcome has the account
// (`seat`).
export async function place({ dir, run, via, call, shown, seats, bin = 'claude', env = process.env, runMs = RUN_MS }) {
  if (call.tool !== DRAFT[via].tool || call.server !== DRAFT[via].server) throw new Error('not a draft tool');
  let r = { state: 'failed', why: 'The desk knows no Claude account to place it with.' };
  try {
    for (const seat of seats) {
      r = { ...outcome(await once({ dir, run, call, shown, seat, bin, env, runMs }), via), seat };
      if (!r.next) break;
    }
  } catch (e) {
    // Only what comes before the run throws (once).
    r = { state: 'failed', why: `Claude Code could not be started (${e.code ?? e.name}), so nothing was placed.` };
  } finally {
    clear(dir, run);
  }
  return r;
}
export const newRun = () => crypto.randomBytes(8).toString('hex');
export const clear = (dir, run) => fs.rmSync(runDir(dir, run), { recursive: true, force: true });
// Clears what runs left that no message knows of (a crash).
export function tidy(dir, runs) {
  const root = path.join(dir, 'placing');
  if (fs.existsSync(root)) for (const f of fs.readdirSync(root)) if (RUN.test(f) && !runs.includes(f)) clear(dir, f);
}

// How a run that outlived its server went: its outcome, or null while it may
// still be under way.
export function settle(dir, placing, via, now) {
  const at = runDir(dir, placing.run);
  const seen = readRun(at);
  if (!seen.result && now - placing.at < RUN_MS + KILL_MS) return null;
  const seat = fromFile(at, 'seat.json');
  clear(dir, placing.run);
  return seen.result ? { ...outcome(seen, via), seat } : { state: 'unknown' };
}
