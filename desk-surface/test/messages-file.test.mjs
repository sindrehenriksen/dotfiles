import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { store, folder } from '../lib/messages-file.mjs';
import { current } from '../lib/messages.mjs';

const cli = new URL('../cli.mjs', import.meta.url).pathname;
const tmp = (t) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dsb-msg-'));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
};
const slack = { via: 'slack', title: 'Tell the crew', by: 'harbour', channel: { id: 'C1', name: 'pontoon' }, text: 'The crane comes at nine.' };
const mail = { via: 'mail', title: 'Answer the yard', by: 'hull', to: [{ name: 'Nora Lind', address: 'nora@example.com' }], subject: 'Slings', text: 'Monday is fine.' };
const message = (dir, ...a) => {
  const r = spawnSync(process.execPath, [cli, 'message', ...a, '--dir', dir], { encoding: 'utf8', env: { ...process.env, CLAUDE_CODE_SESSION_ID: 'sid-1', CLAUDE_CONFIG_DIR: '/seat/one' } });
  return { code: r.status, out: r.stdout.trimEnd(), err: r.stderr.trimEnd() };
};
const file = (dir, name, body) => {
  const f = path.join(dir, name);
  fs.writeFileSync(f, typeof body === 'string' ? body : JSON.stringify(body));
  return f;
};

test('a session puts, reads, rewrites and lists a message, with no server running', (t) => {
  const dir = tmp(t);
  const put = message(dir, 'put', '--file', file(dir, 'm.json', slack));
  assert.equal(put.code, 0, put.err);
  const id = put.out;
  assert.equal(fs.statSync(folder(dir)).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(folder(dir), `${id}.json`)).mode & 0o777, 0o600);
  assert.equal(store(dir).get(id).session, 'sid-1');
  assert.equal(store(dir).get(id).seat, '/seat/one');
  const out = path.join(dir, 'text');
  assert.equal(message(dir, 'read', '--id', id, '--out', out).out, 'version 1, by harbour, waiting');
  assert.equal(fs.readFileSync(out, 'utf8'), 'The crane comes at nine.\n');
  fs.writeFileSync(out, 'The crane comes at ten.\n');
  assert.equal(message(dir, 'write', '--id', id, '--version', '1', '--by', 'ledger', '--file', out).code, 0);
  assert.equal(message(dir, 'read', '--id', id).out, 'version 2, by ledger, waiting\n\nThe crane comes at ten.');
  const late = message(dir, 'write', '--id', id, '--version', '1', '--by', 'ledger', '--file', out);
  assert.equal(late.code, 3);
  assert.match(late.err, /version 2/);
  assert.match(message(dir, 'list').out, new RegExp(`^${id}\tslack\tversion 2\twaiting\tharbour\tTell the crew$`));
});

test('a refusal and a mistake say what to do; the help is whole', (t) => {
  const dir = tmp(t);
  assert.match(message(dir, 'put', '--file', file(dir, 'm.json', { ...slack, channel: undefined })).err, /"channel" or "person"/);
  assert.match(message(dir, 'put', '--file', file(dir, 'm.json', '{')).err, /not JSON/);
  assert.match(message(dir, 'put').err, /--file/);
  assert.equal(message(dir, 'read', '--id', '../../etc').code, 1);
  assert.equal(message(dir, 'place', '--id', 'abcdefgh').code, 2, 'placing is no command');
  const help = message(dir, '--help').out;
  for (const w of ['put', 'read', 'write', 'sent', 'placed', 'withdraw', 'list', '"via"', 'reply_to']) assert.ok(help.includes(w), w);
});

test('while the owner edits, no session changes it, and what they wrote becomes a version', (t) => {
  const dir = tmp(t);
  const s = store(dir);
  const { id } = s.put(mail).message;
  const { file: edit } = s.startEdit(id);
  assert.match(fs.readFileSync(edit, 'utf8'), /^To: Nora Lind <nora@example.com>\nSubject: Slings\n\nMonday/);
  const f = file(dir, 't', 'x');
  assert.match(message(dir, 'write', '--id', id, '--version', '1', '--by', 'x', '--file', f).err, /editing/);
  for (const what of ['withdraw', 'sent', 'placed']) assert.match(message(dir, what, '--id', id, '--by', 'x', '--version', '1').err, /^refused: the owner is editing/, what);
  fs.writeFileSync(edit, 'To: nora@example.com\nSubject: Slings\n\nTuesday.\n');
  assert.equal(s.startEdit(id).file, edit);
  assert.match(fs.readFileSync(edit, 'utf8'), /Tuesday/, 'an edit already there is gone on with');
  const m = s.foldEdit(id).message;
  assert.deepEqual([current(m).own, current(m).text, fs.existsSync(edit)], [true, 'Tuesday.', false]);
  assert.equal(current(s.foldEdit(id).message).n, 2, 'a second time makes nothing');
});

test('undo and redo go through the versions on disk, and a session reads an earlier one', (t) => {
  const dir = tmp(t);
  const s = store(dir);
  const { id } = s.put(slack).message;
  s.rewrite(id, { by: 'ledger', base: 1, source: 'Short.' });
  assert.equal(current(s.step(id, -1).message).text, slack.text);
  assert.equal(current(s.step(id, -1).message).n, 1, 'no further back');
  assert.match(message(dir, 'read', '--id', id).out, /^version 1, by harbour, waiting/);
  assert.equal(message(dir, 'read', '--id', id, '--version', '2').out, 'version 2, by ledger; version 1 is the one that stands\n\nShort.');
  assert.match(message(dir, 'read', '--id', id, '--version', '3').err, /no version 3: it has 1 to 2/);
  assert.equal(current(s.step(id, 1).message).text, 'Short.');
  s.startEdit(id);
  assert.match(s.step(id, -1).refused, /editing/, 'an open edit is taken in first');
});

test('an edit left without being kept is dropped, and still there for redo', (t) => {
  const dir = tmp(t);
  const s = store(dir);
  const { id } = s.put(slack).message;
  const drop = (text) => {
    const { file: f } = s.startEdit(id);
    fs.writeFileSync(f, text);
    fs.writeFileSync(`${f}.dropped`, '');
  };
  drop('Half a tho');
  assert.equal(current(s.foldEdit(id).message).text, slack.text);
  assert.equal(current(s.step(id, 1).message).text, 'Half a tho');
  s.step(id, -1);
  drop('Another');
  const { file: again } = s.startEdit(id);
  assert.equal(fs.readFileSync(again, 'utf8'), `${slack.text}\n`, 'a new edit starts from what stands');
  s.foldEdit(id);
  assert.deepEqual(fs.readdirSync(folder(dir)), [`${id}.json`]);
});

test('sent and placed are of the version that was read, and wait for no placing', (t) => {
  const dir = tmp(t);
  const s = store(dir);
  const { id } = s.put(slack).message;
  fs.writeFileSync(s.startEdit(id).file, 'The owner rewrote it all.');
  s.foldEdit(id);
  assert.match(message(dir, 'sent', '--id', id, '--by', 'harbour').err, /--version/);
  const late = message(dir, 'sent', '--id', id, '--by', 'harbour', '--version', '1');
  assert.equal(late.code, 3);
  assert.match(late.err, /version 2 now, not 1/);
  s.placing(id, { state: 'placing', at: Date.now(), run: 'abcdef12' });
  for (const what of ['sent', 'placed', 'withdraw']) assert.match(message(dir, what, '--id', id, '--by', 'x', '--version', '2').err, /^refused: it is being placed/, what);
  assert.equal(current(s.get(id)).text, 'The owner rewrote it all.');
  assert.match(s.end(id, 'discarded').refused, /being placed/);
  s.placing(id, { state: 'unknown', at: Date.now() });
  assert.equal(message(dir, 'sent', '--id', id, '--by', 'x', '--version', '2').code, 0);
});

test('discarding takes in an edit that was not, so undo brings that back', (t) => {
  const s = store(tmp(t));
  const { id } = s.put(slack).message;
  fs.writeFileSync(s.startEdit(id).file, 'My long own text.');
  s.end(id, 'discarded');
  assert.equal(current(s.undiscard(id).message).text, 'My long own text.');
});

test('one bad file stops nothing else and is counted; no path is built from what is in it', (t) => {
  const dir = tmp(t);
  const s = store(dir, { now: () => Date.now() + 48 * 3600000 });
  const { id } = s.put(slack).message;
  const outside = file(dir, 'x.json', '{}');
  const bad = { aaaaaaaaaa: '{}', bbbbbbbbbb: 'null', cccccccccc: { v: 1, id: '../x', at: 1, by: 'x', via: 'slack', title: 'x', channel: { id: 'C', name: 'x' }, versions: [{ n: 1, at: 1, text: 'x' }], end: { state: 'placed', at: 0 } }, dddddddddd: '{' };
  for (const [k, body] of Object.entries(bad)) file(folder(dir), `${k}.json`, body);
  assert.deepEqual(s.all().map((m) => m.id), [id]);
  assert.equal(s.damaged(), 4);
  s.sweep();
  assert.ok(fs.existsSync(outside));
  assert.throws(() => s.startEdit('cccccccccc'), /damaged/);
  const list = message(dir, 'list');
  assert.deepEqual([list.code, list.out.split('\t')[0]], [0, id]);
  assert.match(list.err, /^note: 4 files in .* can't be read as a message/);
  for (const k of Object.keys(bad)) fs.rmSync(path.join(folder(dir), `${k}.json`));
  s.all();
  assert.equal(s.damaged(), 0);
  assert.equal(s.all().length, 1);
});

test('a session with no config dir set is on the default account', (t) => {
  const dir = tmp(t);
  const env = { ...process.env, HOME: '/home/kari' };
  delete env.CLAUDE_CONFIG_DIR;
  const r = spawnSync(process.execPath, [cli, 'message', 'put', '--file', file(dir, 'm.json', slack), '--dir', dir], { encoding: 'utf8', env });
  assert.equal(store(dir).get(r.stdout.trim()).seat, '/home/kari/.claude');
});

test('the topics a message can go under are those the owner\'s list has', (t) => {
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, 'settings.json'), '{"overview":"work.json"}');
  file(dir, 'work.json', { rows: [{ state: 'you', title: 'a', topic: 'Cranes' }, { state: 'live', title: 'b' }, { state: 'moving', title: 'c', topic: 'Cranes' }] });
  store(dir).put({ ...slack, topic: 'Lines' });
  assert.equal(message(dir, 'topics').out, 'Cranes\nLines');
});

test('sent leaves no text on disk; discarded comes back, its writer told or not; both are cleared', (t) => {
  const dir = tmp(t);
  let now = 1000;
  const s = store(dir, { now: () => now });
  const a = s.put(slack).message.id;
  const b = s.put(mail).message.id;
  s.end(a, 'sent', { by: 'ledger', link: 'https://example.org/x' });
  assert.ok(!fs.readFileSync(path.join(folder(dir), `${a}.json`), 'utf8').includes('crane'));
  assert.equal(s.get(a).called, 'Message in #pontoon');
  assert.ok(s.end(a, 'withdrawn').refused);
  s.end(b, 'discarded');
  assert.equal(s.undiscard(b).message.end, undefined);
  s.end(b, 'discarded');
  s.told(b);
  assert.equal(s.undiscard(b).message.back, true, 'the writer is to hear of it');
  assert.equal(s.told(b).message.back, undefined);
  s.end(b, 'discarded');
  assert.equal(s.dismiss(b).message.end.cleared, true);
  for (const f of ['x.json.1.tmp', 'zzzzzzzzzz.edit.md']) (fs.writeFileSync(path.join(folder(dir), f), 'text'), fs.utimesSync(path.join(folder(dir), f), 1, 1));
  now += 25 * 3600000;
  s.sweep();
  assert.deepEqual(fs.readdirSync(folder(dir)), []);
});

test('a placed one is of the version it was read at', (t) => {
  const s = store(tmp(t));
  const { id } = s.put(slack).message;
  assert.match(s.end(id, 'placed', { base: 2 }).refused, /version 1/);
  assert.ok(s.end(id, 'placed', { base: 1 }).message);
  assert.ok(s.end(id, 'sent').message, 'a placed one is sent from there later');
});

test('two that write at the same time: one of them is refused, none is lost', async (t) => {
  const dir = tmp(t);
  const { id } = store(dir).put(slack).message;
  const codes = await Promise.all(
    [1, 2, 3, 4].map((i) => new Promise((r) => spawn(process.execPath, [cli, 'message', 'write', '--id', id, '--version', '1', '--by', `s${i}`, '--file', file(dir, `t${i}`, `text ${i}`), '--dir', dir], { stdio: 'ignore' }).on('exit', r))),
  );
  assert.deepEqual(codes.sort(), [0, 3, 3, 3]);
  assert.equal(current(store(dir).get(id)).n, 2);
  assert.deepEqual(fs.readdirSync(folder(dir)), [`${id}.json`]);
});

test('a lock left by one that died, and a broken file, stop nothing else', (t) => {
  const dir = tmp(t);
  const s = store(dir);
  const { id } = s.put(slack).message;
  const lock = path.join(folder(dir), `${id}.json.lock`);
  fs.writeFileSync(lock, '');
  fs.utimesSync(lock, 1, 1);
  assert.ok(s.end(id, 'discarded').message);
  fs.writeFileSync(path.join(folder(dir), 'aaaaaaaaaa.json'), '{');
  assert.deepEqual(s.all().map((m) => m.id), [id]);
});

test('the log says what happened, never a text, a name or an address', (t) => {
  const dir = tmp(t);
  const id = message(dir, 'put', '--file', file(dir, 'm.json', { ...mail, topic: 'Cranes' })).out;
  message(dir, 'write', '--id', id, '--version', '1', '--by', 'ledger', '--file', file(dir, 't', 'To: x@example.com\nSubject: q\n\nhello'));
  message(dir, 'sent', '--id', id, '--by', 'ledger', '--version', '2', '--link', 'https://example.org/secret');
  const log = fs.readFileSync(path.join(dir, 'events.log'), 'utf8');
  assert.match(log, new RegExp(id));
  for (const w of ['Nora', 'example', 'Slings', 'Monday', 'hello', 'Cranes', 'ledger', 'hull', 'secret', 'yard']) assert.ok(!log.includes(w), w);
});
