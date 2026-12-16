import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { electronApp, brand, iconFiles } from '../lib/bundle.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'desk-surface-test-'));

test("only npm's Electron.app is the window's bundle to brand", () => {
  assert.equal(electronApp('/c/desk/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'), '/c/desk/node_modules/electron/dist/Electron.app');
  assert.equal(electronApp('/Applications/Electron.app/Contents/MacOS/Electron'), null);
  assert.equal(electronApp('/usr/local/bin/node'), null);
});

test('the icon files follow the drawing script, so a new drawing is drawn anew', () => {
  const dir = tmp();
  const script = path.join(dir, 'icon.swift');
  fs.writeFileSync(script, 'one');
  const a = iconFiles('/state', script);
  fs.writeFileSync(script, 'two');
  const b = iconFiles('/state', script);
  assert.match(a.png, /^\/state\/icon\/dock-[0-9a-f]{12}\.png$/);
  assert.match(a.icns, /^\/state\/icon\/desk-[0-9a-f]{12}\.icns$/);
  assert.notEqual(a.icns, b.icns);
});

test("the bundle's icon file takes the desk's once, signed again only where its signature broke", () => {
  const dir = tmp();
  const app = path.join(dir, 'node_modules', 'electron', 'dist', 'Electron.app');
  fs.mkdirSync(path.join(app, 'Contents', 'Resources'), { recursive: true });
  fs.writeFileSync(path.join(app, 'Contents', 'Resources', 'electron.icns'), 'electron');
  const icns = path.join(dir, 'desk.icns');
  fs.writeFileSync(icns, 'desk');
  const calls = [];
  let verifies = 0;
  const run = (cmd, args) => {
    calls.push(path.basename(cmd));
    if (cmd.endsWith('PlistBuddy')) return { status: 0, stdout: 'electron.icns\n' };
    if (cmd.endsWith('codesign') && args[0] === '--verify') return { status: verifies++ === 0 ? 0 : 1 };
    return { status: 0, stdout: '' };
  };
  assert.deepEqual(brand(app, icns, run), { changed: true, signed: false });
  assert.equal(fs.readFileSync(path.join(app, 'Contents', 'Resources', 'electron.icns'), 'utf8'), 'desk');
  assert.deepEqual(calls, ['PlistBuddy', 'codesign', 'lsregister']);
  assert.deepEqual(brand(app, icns, run), { changed: false });

  fs.writeFileSync(icns, 'desk, drawn anew');
  calls.length = 0;
  assert.deepEqual(brand(app, icns, run), { changed: true, signed: true });
  assert.deepEqual(calls, ['PlistBuddy', 'codesign', 'codesign', 'lsregister']);
  assert.deepEqual(fs.readdirSync(path.join(app, 'Contents', 'Resources')), ['electron.icns']);
});

test('a bundle that cannot be branded says why and is left as it was', () => {
  const r = brand('/nowhere/Electron.app', '/nowhere/desk.icns', () => ({ status: 1, stdout: '' }));
  assert.match(r.error, /ENOENT/);
});
