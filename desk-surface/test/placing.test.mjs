import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { callFor, outcome, place, settle, hookSettings, clear, tidy } from '../lib/placing.mjs';
import { fromInput } from '../lib/messages.mjs';

const make = (raw) => fromInput({ title: 'T', by: 'harbour', ...raw }, { id: 'm1', now: 1 }).message;
const slack = make({ via: 'slack', channel: { id: 'C1', name: 'pontoon' }, thread: '1.2', text: 'At **nine**.' });
const mail = make({ via: 'mail', to: [{ name: 'Nora', address: 'nora@example.com' }], subject: 'Re: Slings', reply_to: 'g1', text: 'Fine.' });
const link = 'https://app.slack.com/client/T1/C1';

// Stands in for `claude`: does what draft-mod does with a fake connector,
// the real hook asked first. $FAKE says how the connector behaves.
const FAKE = `#!${process.execPath}
const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');
const a = process.argv.slice(2), opt = (k) => a[a.indexOf(k) + 1];
const [, run] = opt('-p').split(' ');
const at = path.join(process.env.DESK_DRAFT_DIR, run);
const how = JSON.parse(process.env.FAKE)[process.env.CLAUDE_CONFIG_DIR] ?? 'ok';
fs.appendFileSync(process.env.DESK_DRAFT_DIR + '/../ran', JSON.stringify({ seat: process.env.CLAUDE_CONFIG_DIR, wait: process.env.MCP_CONNECTION_NONBLOCKING, tools: opt('--tools'), sources: opt('--setting-sources') }) + '\\n');
const end = (r) => (fs.writeFileSync(at + '/result.json', JSON.stringify(r)), process.exit(0));
if (how === 'dead') process.exit(1);
const { server, tool, input } = JSON.parse(fs.readFileSync(at + '/call.json'));
fs.writeFileSync(at + '/started', '');
if (how === 'apart') end({ threw: 'no connected MCP tool' });
const hook = JSON.parse(fs.readFileSync(opt('--settings'))).hooks.PreToolUse[0].hooks[0];
const h = spawnSync('/bin/bash', ['-c', hook.command], { input: JSON.stringify({ tool_name: 'mcp__' + server.replace(/[^A-Za-z0-9_-]/g, '_') + '__' + tool, tool_input: input }), encoding: 'utf8' });
if (h.status) end({ threw: 'blocked by hook: ' + h.stderr });
fs.appendFileSync(process.env.DESK_DRAFT_DIR + '/../placed', JSON.stringify(input) + '\\n');
if (how === 'hangs') setInterval(() => {}, 1000);
else if (how === 'gmail') end({ isError: false, text: JSON.stringify({ id: 'r1' }) });
else if (how === 'full') end({ isError: true, text: '{"error":"attached_draft_exists"}' });
else end({ isError: false, text: JSON.stringify({ channel_link: '${link}', draft_id: 'D1' }) });
`;
function desk(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsb-place-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'claude');
  fs.writeFileSync(bin, FAKE, { mode: 0o755 });
  const lines = (f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  const go = (more = {}, how = {}) => place({ dir, run: 'abcdef12', via: 'slack', call: callFor(slack), shown: callFor(slack), seats: ['/one', '/two'], bin, env: { ...process.env, FAKE: JSON.stringify(how) }, ...more });
  return { dir, lines, go };
}

test('the call is the text as it stands, to where it goes', () => {
  assert.deepEqual(callFor(slack), { server: 'claude.ai Slack', tool: 'slack_send_message_draft', input: { channel_id: 'C1', message: 'At **nine**.', thread_ts: '1.2' } });
  assert.deepEqual(callFor(mail).input, { to: ['nora@example.com'], subject: 'Re: Slings', body: 'Fine.', replyToMessageId: 'g1' });
  const signed = callFor(mail, { mail: '<p>K</p>', text: 'K', pictures: [] }).input;
  assert.equal(signed.htmlBody, '<div>Fine.</div><br><p>K</p>');
});

test('placed, once, with its link, on the first account, and nothing left on disk', async (t) => {
  const d = desk(t);
  assert.deepEqual(await d.go(), { state: 'placed', link, seat: '/one' });
  assert.deepEqual(d.lines('ran'), [{ seat: '/one', wait: 'false', tools: '', sources: 'project' }]);
  assert.deepEqual(d.lines('placed'), [callFor(slack).input]);
  assert.deepEqual(fs.readdirSync(path.join(d.dir, 'placing')), []);
});

test('a mail with a signature\'s pictures passes the check, whatever a command line may hold', async (t) => {
  const d = desk(t);
  const sig = { mail: '<img src="cid:att0">', text: 'K', pictures: [{ content: 'A'.repeat(5_900_000), filename: 'signature-1.png', mimeType: 'image/png', inline: true }] };
  const r = await d.go({ via: 'mail', call: callFor(mail, sig), shown: callFor(mail, sig) }, { '/one': 'gmail' });
  assert.equal(r.state, 'placed', r.why);
});

test('a text one space off what was shown is not placed', async (t) => {
  const d = desk(t);
  const shown = callFor(slack);
  shown.input.message += ' ';
  const r = await d.go({ shown });
  assert.equal(r.state, 'failed');
  assert.match(r.why, /not exactly the one you were shown/);
  assert.deepEqual(d.lines('placed'), []);
});

test('another account is tried only when the first is not connected', async (t) => {
  const d = desk(t);
  assert.equal((await d.go({}, { '/one': 'apart' })).state, 'placed');
  assert.deepEqual(d.lines('ran').map((r) => r.seat), ['/one', '/two']);
  const none = await d.go({}, { '/one': 'apart', '/two': 'apart' });
  assert.match(none.why, /No Claude account here is connected to Slack/);
  const e = desk(t);
  assert.equal((await e.go({}, { '/one': 'full' })).state, 'failed');
  assert.equal(e.lines('ran').length, 1);
});

test('a channel that holds a draft already says so', async (t) => {
  assert.match((await desk(t).go({}, { '/one': 'full' })).why, /one draft per channel.*Send or delete it in Slack/);
});

test('no answer is unknown, and is not tried again', async (t) => {
  const d = desk(t);
  assert.deepEqual(await d.go({ runMs: 1500 }, { '/one': 'hangs' }), { state: 'unknown', seat: '/one' });
  assert.equal(d.lines('ran').length, 1);
  assert.equal((await d.go({}, { '/one': 'dead' })).state, 'failed', 'it ended before the call');
  assert.equal((await d.go({ bin: '/none' })).state, 'failed');
});

test('what an answer means', () => {
  const o = (result, started = true) => outcome({ started, result }, 'mail').state;
  assert.equal(o({ threw: 'Request timed out' }), 'unknown');
  assert.equal(o({ isError: true, text: 'socket hang up' }), 'unknown');
  assert.equal(o({ threw: 'something new' }), 'unknown');
  assert.equal(o({ isError: true, text: 'Invalid To header' }), 'failed');
  assert.equal(o({ threw: 'refused: not a draft tool' }, false), 'failed');
  assert.equal(outcome({ started: true, result: { text: '{"id":"r1","viewUrl":"https://evil.example/x"}' } }, 'mail').link, null);
  assert.equal(outcome({ started: true, result: { text: '{"viewUrl":"https://mail.google.com/mail/u/0/#drafts/1"}' } }, 'mail').link, 'https://mail.google.com/mail/u/0/#drafts/1');
});

test('a run that outlived the server is read, or is unknown after its time', (t) => {
  const { dir } = desk(t);
  const at = path.join(dir, 'placing', 'abcdef12');
  const placing = { state: 'placing', at: 1000, run: 'abcdef12' };
  fs.mkdirSync(at, { recursive: true });
  fs.writeFileSync(path.join(at, 'started'), '');
  assert.equal(settle(dir, placing, 'slack', 2000), null);
  fs.writeFileSync(path.join(at, 'result.json'), JSON.stringify({ isError: false, text: link }));
  assert.deepEqual(settle(dir, placing, 'slack', 2000), { state: 'placed', link, seat: null });
  assert.deepEqual(settle(dir, placing, 'slack', 1e6), { state: 'unknown' });
});

test('no send tool exists here, in the run or in its mod', async () => {
  for (const f of ['../lib/placing.mjs', '../draft-mod/hooks/register.ts']) {
    const src = fs.readFileSync(new URL(f, import.meta.url), 'utf8');
    assert.ok(!/slack_send_message['"`]|send_message['"`]|schedule|'reply'|forward/.test(src), f);
    assert.deepEqual([...src.matchAll(/'(claude\.ai \w+)'/g)].map((m) => m[1]).sort(), ['claude.ai Gmail', 'claude.ai Slack'], f);
  }
  await assert.rejects(place({ via: 'slack', call: { server: 'claude.ai Slack', tool: 'other' }, seats: [] }), /not a draft tool/);
  assert.match(hookSettings(callFor(slack), "/it's/p.json").hooks.PreToolUse[0].hooks[0].command, /'mcp__claude_ai_Slack__slack_send_message_draft'$/);
});

test('placed only with evidence of it, failed only on a refusal that is known', () => {
  const o = (text, via = 'slack', more = {}) => outcome({ started: true, result: { isError: false, text, ...more } }, via);
  assert.deepEqual(o('{"channel_link":"https:\\/\\/harbour.slack.com\\/archives\\/C1","draft_id":"D1"}'), { state: 'placed', link: 'https://harbour.slack.com/archives/C1' });
  assert.deepEqual(o('{"draft_id":"D1"}'), { state: 'placed', link: null });
  assert.equal(o('{"id":"r123","message":{"id":"m1"}}', 'mail').state, 'placed');
  assert.equal(o('{"id":"r123"}', 'slack').state, 'unknown', 'Gmail\'s evidence is not Slack\'s');
  assert.match(o('{"error":"attached_draft_exists"}').why, /one draft per channel/);
  assert.match(o('{"ok":false,"error":"failed_to_create_draft"}').why, /could not make the draft/);
  for (const text of ['', 'done', '{}', '[]', 'null', '{"id":""}', '{"id":7}', '{"error":"strange","id":"r1","draft_id":"D1"}', 'see https://api.slack.com/methods', 'about 401 words', 'it was refused by nobody'])
    for (const via of ['slack', 'mail']) assert.deepEqual(o(text, via), { state: 'unknown' }, `${via}: ${text}`);
  assert.equal(o('Something else', 'mail', { isError: true }).state, 'unknown');
  assert.match(outcome({ started: false, result: { threw: 'something new' } }, 'mail').why, /before it reached Gmail/);
});

test('the check\'s own trouble is not called a changed text', () => {
  const why = (threw) => outcome({ started: true, result: { threw } }, 'mail').why;
  assert.match(why('blocked: desk deny-hook: \'x\' tool_input isn\'t one of the pinned set (/p)'), /not exactly the one you were shown/);
  assert.match(why('blocked: desk deny-hook: --pinned file is missing (/p) — denying'), /own check stopped/);
});

test('the call\'s text leaves the disk too when it can\'t be started, and after a crash', async (t) => {
  const d = desk(t);
  const r = await d.go({ bin: 'a\0b' });
  assert.equal(r.state, 'failed');
  assert.match(r.why, /could not be started/);
  assert.deepEqual(fs.readdirSync(path.join(d.dir, 'placing')), []);
  for (const run of ['aaaaaaaa', 'bbbbbbbb']) fs.mkdirSync(path.join(d.dir, 'placing', run));
  tidy(d.dir, ['bbbbbbbb']);
  assert.deepEqual(fs.readdirSync(path.join(d.dir, 'placing')), ['bbbbbbbb']);
  assert.throws(() => clear(d.dir, '../messages'), /not the id of a run/);
});

test('which account placed it is known, after a restart too', async (t) => {
  const d = desk(t);
  assert.equal((await d.go({}, { '/one': 'apart' })).seat, '/two');
  const at = path.join(d.dir, 'placing', 'abcdef12');
  fs.mkdirSync(at, { recursive: true });
  fs.writeFileSync(path.join(at, 'seat.json'), '"/two"');
  fs.writeFileSync(path.join(at, 'result.json'), JSON.stringify({ isError: false, text: link }));
  assert.equal(settle(d.dir, { state: 'placing', at: 1, run: 'abcdef12' }, 'slack', 2).seat, '/two');
});
