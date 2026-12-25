import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { clean, signature, mailBody } from '../lib/signature.mjs';

test('a signature keeps its shape, and its colours only in the mail', () => {
  const s = clean('<div style="color:#123456;position:fixed"><b>Kari Vik</b><br>Harbour &amp; yard <a href="https://example.org/?a=1&amp;b=2">site</a></div>');
  assert.equal(s.page, '<div><b>Kari Vik</b><br>Harbour &amp; yard <a data-link="https://example.org/?a=1&amp;b=2">site</a></div>');
  assert.equal(s.mail, '<div style="color:#123456"><b>Kari Vik</b><br>Harbour &amp; yard <a href="https://example.org/?a=1&amp;b=2">site</a></div>');
  assert.equal(s.text, 'Kari Vik\nHarbour & yard site');
});

test('nothing in it runs, loads or breaks out', () => {
  for (const raw of ['<script>alert(1)</script>x', '<script>alert(1)', '<b onclick="x()">x</b>', '<a href="javascript:x()">x</a>', '<img src=x onerror=x()>x', '<iframe src="//e"></iframe>x', '<b title="><script>">x', '<style>*{}</style>x', '<div style="background:url(https://e.org)">x', '<!-- <script> -->x', '</div></body>x', '<svg onload=x()>x</svg>x', '<p style="color:red;}x{">x']) {
    const s = clean(raw) ?? { page: '', mail: '' };
    for (const html of [s.page, s.mail]) assert.ok(!/<script|onclick|onerror|onload|javascript:|<iframe|<style|url\(|<\/body|<svg|\}/i.test(html), `${raw} -> ${html}`);
    assert.equal((s.page.match(/<(b|div|p|a)\b/g) ?? []).length, (s.page.match(/<\/(b|div|p|a)>/g) ?? []).length, raw);
  }
});

test('a picture goes along attached, from the file or a copy beside it; without one the page says it is left out', () => {
  const raw = '<img alt="Logo" width="80" src="data:image/png;base64,AAAA"><img alt="Badge" style="display:block;height:auto" src="https://example.org/a/b.png?v=1"><img src="http://example.org/c.png">';
  const s = clean(raw);
  const left = (who) => `<span class="no-picture">${who}, not in the mail: there is no copy of it beside the signature</span>`;
  assert.equal(s.page, `<img alt="Logo" src="data:image/png;base64,AAAA" width="80">${left('Badge')}${left('A picture')}`);
  assert.equal(s.mail, '<img alt="Logo" src="cid:att0" width="80">');
  assert.deepEqual(s.pictures, [{ content: 'AAAA', filename: 'signature-1.png', mimeType: 'image/png', inline: true }]);
  const all = clean(raw, (name) => (name === 'b.png' ? { type: 'png', content: 'BBBB' } : { why: 'it is too large' }));
  assert.match(all.page, /<img alt="Badge" src="data:image\/png;base64,BBBB" style="height:auto;display:block"><span class="no-picture">A picture, not in the mail: it is too large<\/span>$/);
  assert.equal(all.mail, '<img alt="Logo" src="cid:att0" width="80"><img alt="Badge" src="cid:att1" style="height:auto;display:block">');
  assert.deepEqual(all.pictures[1], { content: 'BBBB', filename: 'signature-2.png', mimeType: 'image/png', inline: true });
  // The draft tool takes out any picture that is not attached.
  for (const x of [s, all]) assert.deepEqual([...x.mail.matchAll(/<img[^>]*src="([^"]*)"/g)].map((m) => m[1]), x.pictures.map((_, i) => `cid:att${i}`));
});

test('a signature of a picture that can\'t go along is still one, so the mail shows what is missing', () => {
  assert.match(clean('<img alt="Logo" src="https://example.org/a.png">')?.page ?? '', /Logo, not in the mail/);
});

test('a table a generator made keeps its layout, in the window without its colours', () => {
  const s = clean('<table cellpadding="0" border="0" role="presentation"><tbody><tr><td style="font-family: Arial, sans-serif;"><div style="height: 16px; line-height: 16px;">&nbsp;</div><div style="font-size: 12px; color: #000000; margin: 9px;"><span style="font-weight: bold;">Kari Vik</span></div></td></tr></tbody></table>');
  assert.equal(s.mail, '<table border="0" cellpadding="0"><tbody><tr><td style="font-family:Arial, sans-serif"><div style="line-height:16px;height:16px">\u00a0</div><div style="color:#000000;font-size:12px"><span style="font-weight:bold">Kari Vik</span></div></td></tr></tbody></table>');
  assert.equal(s.page, s.mail.replace('color:#000000;', '').replace(' style="font-family:Arial, sans-serif"', ''));
  assert.equal(s.text, 'Kari Vik');
});

test('the setting names the file; with none there is no signature, and one that can\'t be read is said', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsb-sig-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (name, text) => fs.writeFileSync(path.join(dir, name), text);
  assert.equal(signature(dir), null);
  assert.deepEqual(mailBody('Hi <b>', null), { body: 'Hi <b>' });
  write('settings.json', '{"signature":"own/mine.html"}');
  assert.throws(() => signature(dir), /no file there/);
  fs.mkdirSync(path.join(dir, 'own'));
  write('own/mine.html', '<p>Kari</p><img alt="L" src="https://example.org/logo.png">');
  write('own/logo.png', 'png');
  assert.match(signature(dir).page, /src="data:image\/png;base64,cG5n"/);
  assert.equal(mailBody('Hi', signature(dir)).attachments[0].content, 'cG5n');
  write('own/logo.png', Buffer.alloc(2_000_001));
  assert.match(signature(dir).page, /its copy can't be used, it is not a file of at most 2 MB/);
  for (const n of [1, 2, 3, 4]) write(`own/${n}.png`, Buffer.alloc(1_900_000));
  write('own/mine.html', '<img src="1.png"><img src="2.png"><img src="3.png">');
  assert.throws(() => signature(dir), /too large together/);
  write('own/mine.html', '<p>Kari</p>');
  assert.deepEqual(mailBody('Hi <b>\n\nBest, Kari', signature(dir)), { body: 'Hi <b>\n\nBest, Kari\n\nKari', htmlBody: '<div>Hi &lt;b&gt;<br><br>Best, Kari</div><br><p>Kari</p>' });
  write('own/mine.html', ' ');
  assert.equal(signature(dir), null);
});

test('spaces the window shows are in the mail too', () => {
  const sig = { mail: '<p>K</p>', text: 'K', pictures: [] };
  assert.equal(mailBody('a\n    in  two\n\tb', sig).htmlBody, '<div>a<br>&nbsp;&nbsp;&nbsp; in&nbsp; two<br>&nbsp;&nbsp;&nbsp; b</div><br><p>K</p>');
  assert.equal(mailBody('a\n    in', sig).body, 'a\n    in\n\nK');
});
