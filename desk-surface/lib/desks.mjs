// The desks on this machine: the default one, and any named one beside it,
// which `cli.mjs add` sets up (README.md, "A second desk"). A named desk is a
// state dir next to the default's, `desk-surface-<slug>`, with an
// identity.json: its `name`, and the `folder` whose sessions open in it. That
// file is all that says a desk is there.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BASE = 'desk-surface';

// The default desk's state dir: one that outlives a restart, so not /tmp.
export const mainDir = (env = process.env) => path.join(env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'), BASE);

const json = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

export const real = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};

// What the window goes by: its title, and the desktop entry GNOME knows it by.
export function identity(dir) {
  const name = json(path.join(dir, 'identity.json'))?.name;
  return name ? { title: `Desk ${name}`, entry: path.basename(dir) } : { title: 'Desk', entry: BASE };
}

// Every desk in real use, the default first: { dir, folder }.
export function desks(env = process.env) {
  const main = mainDir(env);
  let names = [];
  try {
    names = fs.readdirSync(path.dirname(main)).filter((n) => n.startsWith(`${BASE}-`)).sort();
  } catch {}
  const named = names.map((n) => path.join(path.dirname(main), n)).flatMap((dir) => {
    const id = json(path.join(dir, 'identity.json'));
    return id?.name ? [{ dir, folder: id.folder ?? null }] : [];
  });
  return [{ dir: main, folder: null }, ...named];
}

// The state dirs to look in from the desk at `dir`, itself first: every desk
// in real use, or a scratch one alone, which never reaches those.
export function reach(dir, env = process.env) {
  const all = desks(env).map((d) => d.dir);
  const own = all.find((d) => real(d) === real(dir));
  return own ? [own, ...all.filter((d) => d !== own)] : [dir];
}

// The desk a new terminal in `cwd` opens in: the one whose folder holds it,
// the innermost if several do, else the default. From a scratch desk, that one.
export function deskFor(cwd, dir, env = process.env) {
  if (!desks(env).some((d) => real(d.dir) === real(dir))) return dir;
  const at = real(cwd);
  const holds = desks(env).filter((d) => d.folder && `${at}/`.startsWith(`${real(d.folder)}/`));
  return holds.sort((a, b) => real(b.folder).length - real(a.folder).length)[0]?.dir ?? mainDir(env);
}

// An argument in a desktop entry's Exec: quoted, then its backslashes
// escaped once more, as in every value of the file.
const quoted = (s) => `"${s.replace(/["`$\\]/g, '\\$&').replace(/\\/g, '\\\\').replace(/%/g, '%%')}"`;

// Sets a named desk up, or changes one: its state dir and its launcher, both
// outside this repo. What is not given again stays as it was, and a state dir
// or launcher of that name that is no desk's is refused. Returns { dir, entry },
// the launcher's file.
export function add({ name, folder, notes, color }, { env = process.env, platform = process.platform, svg = new URL('../../linux/desk-surface.svg', import.meta.url) } = {}) {
  if (platform !== 'linux') throw new Error('a second desk is set up on Linux only: its launcher is a desktop entry');
  const slug = typeof name === 'string' && /^[\p{L}\p{N}][\p{L}\p{N} _-]*$/u.test(name) ? name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') : '';
  if (!slug) throw new Error('--name takes letters, digits, spaces, - and _, with an unaccented letter or a digit among them');
  const dir = `${mainDir(env)}-${slug}`;
  const apps = path.join(env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'applications');
  const file = path.join(apps, `${path.basename(dir)}.desktop`);
  // Throws on a file it cannot read, rather than writing over it.
  const kept = (f) => (fs.existsSync(path.join(dir, f)) ? JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) : null);
  const was = kept('identity.json') ?? {};
  if (!was.name) for (const f of [dir, file]) if (fs.existsSync(f)) throw new Error(`${f} is there already and is no desk's: remove it, or take another name`);
  if (was.name && was.name !== name) throw new Error(`the desk "${was.name}" already has ${dir}`);
  const id = { name, folder: folder ? path.resolve(folder) : was.folder, color: color ?? was.color ?? '#d3869b' };
  if (!id.folder || !fs.statSync(id.folder, { throwIfNoEntry: false })?.isDirectory()) throw new Error('--folder takes the folder whose sessions open in this desk');
  if (!/^#[0-9a-f]{6}$/i.test(id.color)) throw new Error('--color takes a color as #rrggbb');

  const notesFile = notes ? { ...kept('notes.json'), file: path.resolve(notes) } : null;
  const launch = kept('launch.json') ?? {};

  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const write = (file, data) => fs.writeFileSync(path.join(dir, file), JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  write('identity.json', id);
  if (notesFile) write('notes.json', notesFile);
  // So that cli.mjs run inside this desk is about this desk.
  write('launch.json', { ...launch, env: { ...launch.env, DESK_SURFACE_DIR: dir } });
  const icon = path.join(dir, 'icon.svg');
  fs.writeFileSync(icon, fs.readFileSync(svg, 'utf8').replaceAll('#83a598', id.color));

  const { title, entry } = identity(dir);
  fs.mkdirSync(apps, { recursive: true });
  fs.writeFileSync(file, `[Desktop Entry]
Type=Application
Name=${title}
Comment=One window over the Claude Code sessions
Exec=${quoted(path.join(os.homedir(), '.local', 'bin', BASE))} --dir ${quoted(dir)}
Icon=${icon}
StartupNotify=true
StartupWMClass=${entry}
Terminal=false
Categories=Development;
`);
  return { dir, entry: file };
}
