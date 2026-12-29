// The stage terminal's look and feel, read from the owner's Ghostty config
// rather than copied from it: font, size, font features, font-thicken, theme
// colours, cursor, padding, copy-on-select, what the bell does and how far
// the wheel scrolls. Read when the window's page loads, so a changed config
// shows on the next window start or reload.
//
// Config files, in the order Ghostty reads them on macOS: the XDG one, then
// Application Support's; in each `config`, then `config.ghostty`. A
// `config-file` is read after the file naming it, relative to that file's
// directory, `?` marking it optional. A key set twice keeps the last value,
// except the lists (font-family, font-feature, palette), which an empty
// value clears. The theme is looked up by name in the config's own themes
// folder, then in the installed app's; a theme that cannot be found leaves
// the fallback colours (today's Gruvbox), which colours set in the config
// itself still override, as in Ghostty.
//
// What is not read: anything else in the config, keybinds included (the
// window's keys are lib/keys.mjs).
import fs from 'node:fs';
import path from 'node:path';

// What the stage drew before it read Ghostty, and what stands in for a key
// the config does not set.
export const FALLBACK = {
  fontFamily: ['Fira Code'],
  fontSize: 13,
  theme: {
    background: '#1d2021', foreground: '#ebdbb2', cursor: '#ebdbb2', selectionBackground: '#504945',
    black: '#1d2021', red: '#cc241d', green: '#98971a', yellow: '#d79921', blue: '#458588', magenta: '#b16286', cyan: '#689d6a', white: '#a89984',
    brightBlack: '#928374', brightRed: '#fb4934', brightGreen: '#b8bb26', brightYellow: '#fabd2f', brightBlue: '#83a598', brightMagenta: '#d3869b', brightCyan: '#8ec07c', brightWhite: '#ebdbb2',
  },
  cursorStyle: 'block',
  cursorBlink: false,
  padding: { top: 6, right: 4, bottom: 4, left: 10 },
  copyOnSelect: false,
  // Ghostty's own defaults for font-thicken and mouse-scroll-multiplier.
  fontThicken: false,
  scroll: { discrete: 3, precision: 1 },
  // Ghostty's own default bell-features.
  bell: { system: false, audio: false, attention: true, title: true, border: false },
};

const PALETTE = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white', 'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite'];
const COLOURS = { background: 'background', foreground: 'foreground', 'cursor-color': 'cursor', 'cursor-text': 'cursorAccent', 'selection-background': 'selectionBackground', 'selection-foreground': 'selectionForeground' };

export function configFiles({ home, xdgConfig } = {}) {
  const xdg = path.join(xdgConfig || path.join(home, '.config'), 'ghostty');
  const app = path.join(home, 'Library', 'Application Support', 'com.mitchellh.ghostty');
  return [xdg, app].flatMap((d) => [path.join(d, 'config'), path.join(d, 'config.ghostty')]);
}

// Where themes are looked up by name: the config's own themes folder, then
// the installed app's.
export function themeDirs({ home, xdgConfig, resources } = {}) {
  return [
    path.join(xdgConfig || path.join(home, '.config'), 'ghostty', 'themes'),
    ...(resources ? [path.join(resources, 'themes')] : []),
    '/Applications/Ghostty.app/Contents/Resources/ghostty/themes',
    path.join(home, 'Applications', 'Ghostty.app', 'Contents', 'Resources', 'ghostty', 'themes'),
    '/usr/share/ghostty/themes',
  ];
}

const unquote = (v) => (/^".*"$/.test(v) ? v.slice(1, -1) : v);

// `key = value` lines, comments and blank lines dropped, quotes taken off.
export function parse(text) {
  const out = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    out.push([line.slice(0, eq).trim(), unquote(line.slice(eq + 1).trim())]);
  }
  return out;
}

const LISTS = new Set(['font-family', 'font-feature']);

function apply(state, key, value) {
  if (LISTS.has(key)) state[key] = value === '' ? [] : [...(state[key] ?? []), value];
  else if (key === 'palette') {
    if (value === '') state.palette = {};
    const m = /^(\d+)\s*=\s*(.+)$/.exec(value);
    if (m) state.palette = { ...state.palette, [Number(m[1])]: m[2].trim() };
  } else state[key] = value;
}

// The settings of `files` and what they include, as { key: value } with the
// lists as arrays, and which files were read. `read` returns a file's text,
// or throws when it is missing.
export function load(files, read = (f) => fs.readFileSync(f, 'utf8')) {
  const state = {};
  const used = [];
  const missing = [];
  const seen = new Set();
  const visit = (file, optional) => {
    if (seen.has(file)) return;
    seen.add(file);
    let text;
    try {
      text = read(file);
    } catch {
      if (!optional) missing.push(file);
      return;
    }
    used.push(file);
    const includes = [];
    for (const [k, v] of parse(text)) {
      if (k === 'config-file') {
        if (v) includes.push(v);
      } else apply(state, k, v);
    }
    for (const inc of includes) {
      const opt = inc.startsWith('?');
      const name = unquote(opt ? inc.slice(1) : inc);
      visit(path.resolve(path.dirname(file), name), opt);
    }
  };
  for (const f of files) visit(f, true);
  return { state, used, missing };
}

// The theme's file: an absolute path as given, else the first folder that
// has it. `light:A,dark:B` picks by `dark`.
export function themeFile(name, dirs, dark = true, exists = fs.existsSync) {
  if (!name) return null;
  if (name.includes(':') && /(^|,)\s*(light|dark)\s*:/.test(name)) {
    const pick = Object.fromEntries(name.split(',').map((p) => p.split(':').map((s) => s.trim())));
    name = pick[dark ? 'dark' : 'light'];
    if (!name) return null;
  }
  if (path.isAbsolute(name)) return exists(name) ? name : null;
  if (name.includes('/')) return null;
  for (const d of dirs) if (exists(path.join(d, name))) return path.join(d, name);
  return null;
}

const colour = (v) => (/^[0-9a-f]{6}$/i.test(v) ? `#${v}` : v);

// The colours a set of settings gives, in xterm.js's names.
function colours(state) {
  const out = {};
  for (const [k, name] of Object.entries(COLOURS)) if (state[k]) out[name] = colour(state[k]);
  for (const [i, v] of Object.entries(state.palette ?? {})) if (PALETTE[i]) out[PALETTE[i]] = colour(v);
  return out;
}

// Ghostty's font-feature values as CSS font-feature-settings: `liga`,
// `+liga`, `-calt`, `calt=0`, `cv01=2`, or several separated by commas.
export function featureSettings(features) {
  const out = new Map();
  for (const f of features.flatMap((x) => x.split(',')).map((x) => x.trim()).filter(Boolean)) {
    const m = /^([+-]?)([a-z0-9]{4})(?:\s*=\s*(\d+))?$/i.exec(f);
    if (!m) continue;
    const value = m[1] === '-' ? 'off' : m[3] == null ? 'on' : m[3] === '0' ? 'off' : m[3] === '1' ? 'on' : m[3];
    out.set(m[2], value);
  }
  return [...out].map(([tag, v]) => `"${tag}" ${v}`).join(', ');
}

const CURSOR = { block: 'block', block_hollow: 'block', bar: 'bar', underline: 'underline' };

// "4" is both sides, "4,8" the first and the second.
function pair(v) {
  if (v == null || v === '') return null;
  const [a, b = a] = String(v).split(',').map((x) => Number(x.trim()));
  return Number.isFinite(a) && Number.isFinite(b) ? [a, b] : null;
}

// The text's size in CSS px, from Ghostty's points: 72 to the inch on a Mac,
// where a px is a point, and 96 on Linux. `own` is the desk's `fontSize`
// setting, in points too, passed over when no text could be read at it.
// Without it the size is Ghostty's, less a point on Linux, where Ghostty's 13
// is 17 px and the desk has columns to fit.
export function fontPx(points, own, platform = process.platform) {
  const linux = platform === 'linux';
  const pt = own >= 4 && own <= 72 ? own : linux ? points - 1 : points;
  return linux ? (pt * 96) / 72 : pt;
}

// The look for the stage, from settings `load` read and the theme's own
// settings (null when it was not found).
export function look(state, themeState = null, { fontSize, platform } = {}) {
  const features = state['font-feature'] ?? [];
  const css = featureSettings(features);
  const off = (tag) => new RegExp(`"${tag}" off`).test(css);
  const size = Number(state['font-size']);
  const x = pair(state['window-padding-x']);
  const y = pair(state['window-padding-y']);
  const blink = state['cursor-style-blink'];
  const copy = state['copy-on-select'];
  return {
    fontFamily: state['font-family']?.length ? state['font-family'] : FALLBACK.fontFamily,
    fontSize: fontPx(size > 0 ? size : FALLBACK.fontSize, fontSize, platform),
    fontFeatureSettings: css || null,
    // Programming ligatures are calt in most fonts, liga in a few.
    ligatures: !(off('calt') && off('liga')),
    theme: { ...FALLBACK.theme, ...(themeState ? colours(themeState) : {}), ...colours(state) },
    cursorStyle: CURSOR[state['cursor-style']] ?? FALLBACK.cursorStyle,
    cursorBlink: blink === 'true' ? true : blink === 'false' ? false : FALLBACK.cursorBlink,
    padding: { top: y?.[0] ?? FALLBACK.padding.top, bottom: y?.[1] ?? FALLBACK.padding.bottom, left: x?.[0] ?? FALLBACK.padding.left, right: x?.[1] ?? FALLBACK.padding.right },
    // On macOS `true` is the system clipboard; `primary` is Linux's alone.
    copyOnSelect: copy === 'clipboard' || copy === 'both' || copy === 'true',
    fontThicken: state['font-thicken'] === 'true',
    scroll: scrollMultiplier(state['mouse-scroll-multiplier']),
    bell: bellFeatures(state['bell-features']),
  };
}

// Ghostty's `mouse-scroll-multiplier`: one number for both kinds of device,
// or `precision:` and `discrete:` parts; clamped as Ghostty clamps it.
export function scrollMultiplier(value) {
  const out = { ...FALLBACK.scroll };
  const clamp = (n) => Math.min(10000, Math.max(0.01, n));
  for (const part of String(value ?? '').split(',').map((x) => x.trim()).filter(Boolean)) {
    const m = /^(?:(precision|discrete):)?\s*([\d.]+)$/.exec(part);
    if (!m || !Number.isFinite(Number(m[2]))) continue;
    for (const k of m[1] ? [m[1]] : ['precision', 'discrete']) out[k] = clamp(Number(m[2]));
  }
  return out;
}

// Ghostty's `bell-features`: a feature left out keeps its default, `no-`
// turns one off, `true` and `false` set them all.
export function bellFeatures(value) {
  const out = { ...FALLBACK.bell };
  for (const f of String(value ?? '').split(',').map((x) => x.trim()).filter(Boolean)) {
    if (f === 'true' || f === 'false') for (const k of Object.keys(out)) out[k] = f === 'true';
    else if (f.startsWith('no-') && f.slice(3) in out) out[f.slice(3)] = false;
    else if (f in out) out[f] = true;
  }
  return out;
}

// Ghostty's own cap on each tab's memory (lib/launch.mjs, scoped), which it
// has on Linux only; null for none.
export function memoryLimit({ env = process.env, platform = process.platform, readFile } = {}) {
  if (platform !== 'linux') return null;
  return load(configFiles({ home: env.HOME, xdgConfig: env.XDG_CONFIG_HOME }), readFile).state['linux-cgroup-memory-limit'] || null;
}

// Everything above against this machine: the look, and what it came from
// for the log. `fontSize` is the desk's own setting.
export function read({ env = process.env, dark = true, readFile = (f) => fs.readFileSync(f, 'utf8'), exists = fs.existsSync, fontSize, platform } = {}) {
  const where = { home: env.HOME, xdgConfig: env.XDG_CONFIG_HOME, resources: env.GHOSTTY_RESOURCES_DIR };
  const { state, used, missing } = load(configFiles(where), readFile);
  const theme = themeFile(state.theme, themeDirs(where), dark, exists);
  let themeState = null;
  if (theme) {
    try {
      themeState = {};
      // A theme cannot name another theme or include a file.
      for (const [k, v] of parse(readFile(theme))) if (k !== 'theme' && k !== 'config-file') apply(themeState, k, v);
    } catch {
      themeState = null;
    }
  }
  return { look: look(state, themeState, { fontSize, platform }), files: used, missing, theme: state.theme ?? null, themeFile: themeState ? theme : null };
}
