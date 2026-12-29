import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { read, fontPx, parse, featureSettings, themeFile, bellFeatures, scrollMultiplier, FALLBACK } from '../lib/ghostty.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'ghostty');
// The fixture stands in for the machine: nothing outside it is looked at.
const exists = (f) => f.startsWith(root) && fs.existsSync(f);
// Sizes are the Mac's here, where a point is a px, whatever the tests run on.
const platform = 'darwin';
const env = { HOME: path.join(root, 'home'), XDG_CONFIG_HOME: path.join(root, 'xdg'), GHOSTTY_RESOURCES_DIR: path.join(root, 'app') };

test('the stage takes font, size, features, cursor, padding and copy-on-select from the Ghostty config', () => {
  const r = read({ env, exists, platform });
  assert.deepEqual(r.look.fontFamily, ['Fira Code']);
  // The include is read after the file naming it, so its size wins.
  assert.equal(r.look.fontSize, 14);
  assert.equal(r.look.fontFeatureSettings, '"liga" on, "calt" on');
  assert.equal(r.look.ligatures, true);
  assert.equal(r.look.cursorStyle, 'bar');
  // Application Support's config is read after the XDG one.
  assert.equal(r.look.cursorBlink, false);
  assert.equal(r.look.copyOnSelect, true);
  assert.deepEqual(r.look.padding, { top: 3, bottom: 5, left: 4, right: 4 });
  assert.deepEqual(r.files.map((f) => path.relative(root, f)), ['xdg/ghostty/config', 'home/Library/Application Support/com.mitchellh.ghostty/config', 'home/Library/Application Support/com.mitchellh.ghostty/extra']);
  assert.deepEqual(r.missing, []);
});

test('the theme is resolved to its colours, and colours in the config itself win over it', () => {
  const r = read({ env, exists, platform });
  assert.equal(path.relative(root, r.themeFile), 'app/themes/Fixture Dark');
  const t = r.look.theme;
  assert.equal(t.background, '#202020');
  assert.equal(t.black, '#101010');
  assert.equal(t.red, '#aa0000');
  assert.equal(t.brightWhite, '#fefefe');
  assert.equal(t.cursor, '#e0e0e0');
  assert.equal(t.cursorAccent, '#101010');
  assert.equal(t.selectionBackground, '#404040');
  assert.equal(t.selectionForeground, '#f0f0f0');
  assert.equal(t.foreground, '#c0ffee');
  // What the theme leaves unset keeps the fallback's.
  assert.equal(t.green, FALLBACK.theme.green);
});

test('a theme that cannot be found leaves today\'s colours', () => {
  const readFile = (f) => fs.readFileSync(f, 'utf8').replace('theme = Fixture Dark', 'theme = No Such Theme');
  const r = read({ env, exists, platform, readFile });
  assert.equal(r.themeFile, null);
  assert.equal(r.theme, 'No Such Theme');
  assert.deepEqual(r.look.theme, { ...FALLBACK.theme, foreground: '#c0ffee' });
});

test('with no config at all, the stage looks as it did before it read one', () => {
  const r = read({ env: { HOME: path.join(root, 'nowhere') }, exists, platform });
  assert.deepEqual(r.files, []);
  assert.deepEqual(r.look, { ...FALLBACK, fontFeatureSettings: null, ligatures: true });
});

test('a required include that is missing is named; an optional one is not', () => {
  const readFile = (f) => (f.endsWith('extra') ? (() => { throw new Error('ENOENT'); })() : fs.readFileSync(f, 'utf8'));
  const r = read({ env, exists, platform, readFile });
  assert.deepEqual(r.missing.map((f) => path.basename(f)), ['extra']);
  assert.equal(r.look.fontSize, 13);
});

test('lines: comments and blanks are skipped, quotes come off, an empty value is kept', () => {
  assert.deepEqual(parse('# c\n\nfont-family = "Fira Code"\nfont-feature =\n  theme=x  \n'), [
    ['font-family', 'Fira Code'],
    ['font-feature', ''],
    ['theme', 'x'],
  ]);
});

test('font features in Ghostty\'s forms become CSS, and turning calt and liga off ends the ligatures', () => {
  assert.equal(featureSettings(['liga', '-calt', 'ss01=0', 'cv01=2', '+zero']), '"liga" on, "calt" off, "ss01" off, "cv01" 2, "zero" on');
  assert.equal(featureSettings(['-calt, -liga']), '"calt" off, "liga" off');
  const readFile = (f) => fs.readFileSync(f, 'utf8').replace('font-feature = liga\nfont-feature = calt', 'font-feature = -calt\nfont-feature = -liga');
  assert.equal(read({ env, exists, platform, readFile }).look.ligatures, false);
});

test('the bell does what Ghostty\'s bell-features says, on top of its defaults', () => {
  assert.deepEqual(bellFeatures(undefined), { system: false, audio: false, attention: true, title: true, border: false });
  assert.deepEqual(bellFeatures('system,no-title'), { system: true, audio: false, attention: true, title: false, border: false });
  assert.deepEqual(bellFeatures('false'), { system: false, audio: false, attention: false, title: false, border: false });
  assert.equal(read({ env, exists, platform }).look.bell.attention, true);
});

test('font-thicken and the wheel\'s multiplier come from the config, else Ghostty\'s defaults', () => {
  assert.equal(read({ env, exists, platform }).look.fontThicken, false);
  assert.deepEqual(read({ env, exists, platform }).look.scroll, { discrete: 3, precision: 1 });
  const readFile = (f) => fs.readFileSync(f, 'utf8').replace('cursor-style = bar', 'cursor-style = bar\nfont-thicken = true\nmouse-scroll-multiplier = precision:0.5');
  const r = read({ env, exists, platform, readFile });
  assert.equal(r.look.fontThicken, true);
  assert.deepEqual(r.look.scroll, { discrete: 3, precision: 0.5 });
  assert.deepEqual(scrollMultiplier('2'), { discrete: 2, precision: 2 });
  assert.deepEqual(scrollMultiplier('discrete:0,precision:x'), { discrete: 0.01, precision: 1 });
});

test('a light and dark theme pair picks by the system\'s appearance; a name with a slash is no theme', () => {
  const dirs = [path.join(root, 'app', 'themes')];
  assert.equal(path.basename(themeFile('light:Nope, dark:Fixture Dark', dirs, true, exists)), 'Fixture Dark');
  assert.equal(themeFile('light:Nope, dark:Fixture Dark', dirs, false, exists), null);
  assert.equal(themeFile('../themes/Fixture Dark', dirs, true, exists), null);
});

test('the text is Ghostty\'s size on a Mac and a point less on Linux, in points, and the desk\'s own setting wins', () => {
  assert.equal(fontPx(13, undefined, 'darwin'), 13);
  assert.equal(fontPx(13, undefined, 'linux'), 16);
  assert.equal(fontPx(13, 15, 'darwin'), 15);
  assert.equal(fontPx(13, 9, 'linux'), 12);
  for (const no of [0, -13, 1, 1300, Infinity, NaN]) assert.equal(fontPx(13, no, 'darwin'), 13, `${no}`);
  assert.equal(read({ env, exists, platform: 'linux', fontSize: 13.5 }).look.fontSize, 18);
});
