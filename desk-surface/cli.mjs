#!/usr/bin/env node
// Command-line driver for the server. State dir from --dir, else
// $DESK_SURFACE_DIR, else ~/.local/state/desk-surface (under $XDG_STATE_HOME
// when set). With a second desk (lib/desks.mjs) and no --dir, `open` and
// `shell` go to the desk whose folder holds --cwd, and `where`, `show` and
// `restart` with --session to the one that has the session.
//
//   cli.mjs serve  --dir D                      start the server (and holder)
//   cli.mjs open   --dir D --cwd C [--seat S] [--resume ID] [--name N]
//                  [--prompt P] [--id X]        a Claude Code session, started as
//                                               a terminal on this seat starts one,
//                                               in a terminal whose shell stays; the
//                                               seat defaults to $CLAUDE_CONFIG_DIR
//   cli.mjs shell  --dir D [--cwd C] [--id X]   a new terminal, its shell starting nothing
//   cli.mjs spawn  --dir D --id X --config C [--settings F] [--root R]
//                                               a scratch Claude Code session
//   cli.mjs list   --dir D
//   cli.mjs screen --dir D --id X               screen text and its reading
//   cli.mjs reply  --dir D --id X --text T      type T in the prompt box, submit
//   cli.mjs answer --dir D --id X --choice allow|deny
//   cli.mjs pick   --dir D --id X --option N    pick option N in a choice dialog
//   cli.mjs trust  --dir D --id X --path P      trust the folder P at Claude
//                                               Code's first-start question
//   cli.mjs capture --dir D --id X --name N     save the screen as the test
//                                               fixture test/fixtures/N.json
//                                               (scratch sessions only)
//   cli.mjs keys   --dir D --id X --data JSON   raw keystrokes (a JSON string)
//   cli.mjs kill   --dir D --id X               close a terminal, ending what runs there
//   cli.mjs stop   --dir D                      end every session and the holder
//   cli.mjs restore --dir D [--ids X,Y]         bring back what the restore file
//                                               has and the holder does not,
//                                               unsent text included
//   cli.mjs message put|topics|read|write|sent|placed|withdraw|list
//                                               a Slack or Gmail message for the
//                                               owner to read, change and place:
//                                               `cli.mjs message --help` first
//   cli.mjs log    --dir D [--n 40]             the last events, one per line
//   cli.mjs update --dir D [--dry-run] [--holder | --auto]
//                                               take in new code after a pull
//                                               (lib/update.mjs): reloads the
//                                               window, restarts the server in
//                                               place, runs npm ci (beside the
//                                               node_modules in use, first)
//                                               when the lockfile moved;
//                                               --holder also
//                                               restarts the holder, by stop
//                                               and restore; --auto, as the
//                                               server runs it on its own,
//                                               leaves npm ci and a window
//                                               that would start again for
//                                               the key
//   cli.mjs restart --dir D (--id X | --session SID) [--force]
//                                               end its claude, which the terminal's
//                                               shell resumes in place, unsent
//                                               text put back; refused, saying
//                                               why, while it would lose a turn, a
//                                               question, running subagents or
//                                               part of its draft: --force
//                                               restarts over those
//   cli.mjs where  --dir D --session SID        whether the desk hosts that
//                                               Claude Code session: prints
//                                               `<desk id>\t<running|stopped>\t<state dir>`,
//                                               exit 0; exit 1 when it does not
//   cli.mjs show   --dir D (--id X | --session SID)
//                                               stage it in the window and
//                                               bring the window forward;
//                                               exit 3 when the desk does not
//                                               host it or is not running
//   cli.mjs window --dir D [--focus] [--window-args 'A B']
//                                               open the window, or bring the
//                                               open one forward (the
//                                               launcher's command)
//   cli.mjs add    --name N --folder F [--notes FILE] [--color '#rrggbb']
//                                               set up a second desk beside the
//                                               default one, for the sessions in
//                                               the folder F, or change it (Linux)
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { client, startServer, defaultDir } from './lib/client.mjs';
import { reach, deskFor, add } from './lib/desks.mjs';
import { tail, format, logFile, logger } from './lib/log.mjs';
import * as update from './lib/update.mjs';
import * as restore from './lib/restore.mjs';
import { EXIT_WAIT_MS, RESTART_MAX_MS } from './lib/restart.mjs';
import { launch, scratchRoot } from './measure/scratch.mjs';
import { iconFiles, brand } from './lib/bundle.mjs';
import { run as message } from './lib/message-cli.mjs';
import { CMD } from './lib/mods.mjs';

const [cmd, ...rest] = process.argv.slice(2);
const opt = {};
for (let i = 0; i < rest.length; i++) {
  if (!rest[i].startsWith('--')) continue;
  // A flag with no value after it (--force, --dry-run) is true; these
  // always take the next word, which may itself start with --.
  const always = ['text', 'prompt', 'data', 'window-args'].includes(rest[i].slice(2));
  if (rest[i + 1] === undefined || (!always && rest[i + 1].startsWith('--'))) opt[rest[i].slice(2)] = true;
  else opt[rest[i].slice(2)] = rest[i + 1], i++;
}
// Before anything runs: an update asked for its help would restart the window.
if ((opt.help && cmd !== 'message') || cmd === 'help') {
  const lines = fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1);
  console.log(lines.slice(0, lines.findIndex((l) => !l.startsWith('//'))).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  process.exit(0);
}
const given = !!opt.dir;
opt.dir = path.resolve(opt.dir || defaultDir());
// A refusal (open on a session running elsewhere, say) is a message, not a
// stack trace.
process.on('uncaughtException', (e) => {
  console.error(`error: ${e.message}`);
  process.exit(1);
});

function printScreen(r) {
  const { screen, state } = r;
  for (const [i, l] of screen.lines.entries()) console.log(String(i).padStart(2), '|' + l);
  console.log(`cursor ${screen.cursor.x},${screen.cursor.y} buffer ${screen.buffer} bells ${screen.bells} title ${JSON.stringify(screen.title)}`);
  console.log(JSON.stringify(state));
}

if (cmd === 'add') {
  const r = add(opt);
  console.log(`state dir: ${r.dir}\nlauncher: ${r.entry}`);
  process.exit(0);
}
if (!given && (cmd === 'open' || cmd === 'shell')) opt.dir = deskFor(opt.cwd || '.', opt.dir);
if (cmd === 'message') {
  const r = message(rest[0]?.startsWith('--') ? null : rest[0], opt, { dir: opt.dir });
  if (r.out) console.log(r.out);
  if (r.err) console.error(`${{ 0: 'note', 3: 'refused' }[r.code] ?? 'error'}: ${r.err}`);
  process.exit(r.code);
}
if (cmd === 'log') {
  for (const e of tail(logFile(opt.dir), Number(opt.n || 40))) console.log(format(e));
  process.exit(0);
}
if (cmd === 'serve') {
  console.log(JSON.stringify(await startServer(opt.dir)));
  process.exit(0);
}

// The running server, or null: these commands never start one.
async function running(dir = opt.dir) {
  try {
    const c = await client(dir);
    return { c, ping: await c.call({ op: 'ping' }, 3000) };
  } catch {
    return null;
  }
}

// A process that has exited but whose parent has not yet reaped it still
// answers a signal 0; ps says Z for it, and it counts as gone.
const alive = (pid) => {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  const ps = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' });
  return !ps.stdout?.trim().startsWith('Z');
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The window, started detached from this command, on this checkout.
function launchWindow({ focus = false, stage = null, dir = opt.dir } = {}) {
  const electron = path.join(update.ROOT, 'node_modules', '.bin', 'electron');
  // --window-args: more for the window, split on spaces (a test's off-screen run).
  const more = typeof opt['window-args'] === 'string' ? opt['window-args'].split(' ').filter(Boolean) : [];
  const args = [path.join(update.ROOT, 'app', 'main.mjs'), '--dir', dir, ...(focus ? ['--focus'] : []), ...(stage ? ['--stage', stage] : []), ...more];
  // The bundle's icon, ahead of the start, so app switchers that read it
  // show the desk's from this one (lib/bundle.mjs); the window draws it
  // into the state dir the first time.
  const icns = iconFiles(dir).icns;
  if (fs.existsSync(icns)) brand(path.join(update.ROOT, 'node_modules', 'electron', 'dist', 'Electron.app'), icns);
  spawn(electron, args, { detached: true, stdio: 'ignore', cwd: update.ROOT }).unref();
}

// Where a session is, as { id, state, dir }, or null: in the desk --dir
// names, else in any, one that runs it ahead of one that has it stopped.
// Asked by the session tools before they act on a Ghostty tab, so it is quick
// and starts nothing: the server when one runs, else the restore file, where
// every session is stopped until restored.
async function whereIs(sessionId) {
  let stopped = null;
  for (const dir of given ? [opt.dir] : reach(opt.dir)) {
    const r = await running(dir);
    // A desk that fails to answer does not keep the next from being asked.
    const answer = await r?.c.call({ op: 'where', sessionId }).catch(() => null);
    const w = answer ? answer.where : restore.where(restore.load(dir), sessionId);
    r?.c.close();
    if (w?.state === 'running') return { ...w, dir };
    if (w) stopped ??= { ...w, dir };
  }
  return stopped;
}

if (cmd === 'where') {
  const w = await whereIs(opt.session);
  if (w) console.log(`${w.id}\t${w.state}\t${w.dir}`);
  process.exit(w ? 0 : 1);
}
if (!given && opt.session && (cmd === 'show' || cmd === 'restart')) opt.dir = (await whereIs(opt.session))?.dir ?? opt.dir;

if (cmd === 'window' || cmd === 'show') {
  const r = await running();
  let id = null;
  if (cmd === 'show') {
    // Exit 3: not the desk's to show, so a caller goes on to the session's
    // tab (nvim/lua/desk/hotkey.lua).
    const notHere = (why) => (console.error(why), process.exit(3));
    if (!r) notHere('the desk is not running');
    try {
      id = (await r.c.call({ op: 'ask', kind: 'show', id: opt.id, sessionId: opt.session })).id;
    } catch (e) {
      if (/does not host/.test(e.message)) notHere(e.message);
      throw e;
    }
  }
  if (r?.ping.window) {
    // GNOME lets a window come forward only on a launch's token, which a
    // second start hands to the open one (app/main.mjs, second-instance).
    if (process.env.XDG_ACTIVATION_TOKEN) launchWindow({ focus: true, stage: id });
    else if (cmd === 'window') await r.c.call({ op: 'ask', kind: 'front' });
    console.log(id ? `${id}: shown in the open window` : 'brought the open window forward');
  } else {
    launchWindow({ focus: cmd === 'show' || !!opt.focus, stage: id });
    console.log(id ? `${id}: opening the window on it` : 'opening the window');
  }
  process.exit(0);
}

if (cmd === 'update') {
  // Its output may go to a window that closes part way (a dependency
  // change), and the update must go on: lines also go to the event log.
  process.stdout.on('error', () => {});
  const ulog = logger(logFile(opt.dir), 'update');
  const say = (line) => {
    try {
      console.log(line);
    } catch {}
    ulog('update', { line });
  };
  const r = await running();
  const ping = r?.ping;
  if (ping?.root && ping.root !== update.ROOT && !opt.holder) {
    say(`the desk runs from ${ping.root}, not ${update.ROOT}: update from there, or move it here with \`update --holder\` from this checkout`);
    process.exit(1);
  }
  const windowCode = ping?.window?.code;
  const p = update.plan(update.ROOT, {
    server: ping ? (ping.code ?? {}) : null,
    holder: ping ? ping.holder?.code : null,
    window: windowCode?.window ?? null,
    page: windowCode?.page ?? null,
  });
  const windowUp = !!ping?.window;
  for (const l of update.describe(p, { serverUp: !!ping, windowUp, holderToo: !!opt.holder })) say(l);
  if (opt['dry-run']) process.exit(0);
  const t0 = Date.now();
  // What was done, for the window's update line (update-done.json), and
  // what an automatic one left for the key.
  const did = [];
  let waiting = null;
  const auto = !!opt.auto && !opt.holder;
  const done = (failed = null) => fs.writeFileSync(path.join(opt.dir, 'update-done.json'), JSON.stringify({ at: Date.now(), did, failed, auto, waiting }) + '\n', { mode: 0o600 });
  // The server decided it is a quiet moment (lib/update.mjs, auto); this
  // takes in what loses nothing and moves nothing, and says what waits.
  if (auto) {
    if (p.deps) {
      say('auto: the dependencies changed; npm ci waits for the key');
      process.exit(1);
    }
    if (windowUp && p.window) {
      waiting = `the window starts again on ${CMD} + u, u`;
      say(`auto: ${waiting}, not on its own, where it would come in front`);
      Object.assign(p, { window: null, page: null });
    }
    // The server never goes alone to code the running page cannot follow
    // (lib/update.mjs, auto): checked again here, since the checkout may
    // have moved since the server decided.
    const disk = update.diskCompat(update.ROOT);
    if (p.server && windowUp && !p.page && ping.window.compat !== disk) {
      say(`auto: the server's new code needs the window's page to follow (compatibility ${disk ?? 'unknown'}, the page's ${ping.window.compat ?? 'unknown'}); nothing done`);
      process.exit(1);
    }
  }
  const windowDid = () => {
    if (windowUp && (p.deps || p.window)) did.push('window started again');
    else if (windowUp && p.page) did.push('window reloaded');
  };
  // Before anything is stopped, beside the node_modules in use: a failure
  // leaves every part running as it was (lib/update.mjs, stageDeps).
  const npmCi = () => {
    const other = update.lockDeps(update.ROOT);
    if (other) {
      say(`deps: another update (pid ${other}) is installing them; nothing was stopped or changed: update again once it is done`);
      done('another desk was installing the dependencies; nothing was stopped or changed');
      process.exit(1);
    }
    say('deps: running npm ci beside the dependencies in use');
    const x = update.stageDeps(update.ROOT, (cmd, args, cwd) => spawnSync(cmd, args, { cwd, stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8' }));
    if (!x.ok) {
      say(`deps: npm ci failed (${x.why}); nothing was stopped or changed: the window, the server and the holder run on the dependencies they had`);
      done('npm ci failed; nothing was stopped or changed');
      process.exit(1);
    }
    say(`deps: installed in ${((Date.now() - t0) / 1000).toFixed(1)} s; swapped in once the window has closed`);
    did.push('npm ci ran');
  };
  // The server ends once what it is typing is done, a restart included
  // (lib/restart.mjs, EXIT_WAIT_MS); this waits a little longer.
  const GONE_MS = EXIT_WAIT_MS + 10000;
  const serverGone = async (pid) => {
    for (let i = 0; i < GONE_MS / 100 && alive(pid); i++) await sleep(100);
    return !alive(pid);
  };
  // The other desks' windows run from the same node_modules: they close for
  // the swap too, and open again after it. Their servers go on with what they
  // have loaded, and each desk's own update line offers what changed for it.
  // One that cannot be asked does not stop this desk's update half way.
  const closed = [];
  const closeOthers = async () => {
    for (const dir of reach(opt.dir).slice(1)) {
      const o = await running(dir);
      if (o?.ping.window && o.ping.root === update.ROOT) {
        await o.c.call({ op: 'ask', kind: 'quit' }).catch(() => {});
        for (let i = 0; i < 50 && alive(o.ping.window.pid); i++) await sleep(100);
        closed.push(dir);
        say(`deps: closed the window of ${dir} for the swap`);
      }
      o?.c.close();
    }
  };
  const openOthers = () => closed.splice(0).forEach((dir) => launchWindow({ dir }));
  if (p.deps) npmCi();
  if (opt.holder) {
    say('holder: stopping every session, the holder and the server; restore brings them back with their unsent text');
    if (windowUp && p.deps) await r.c.call({ op: 'ask', kind: 'quit' });
    if (ping) {
      await r.c.call({ op: 'holder-shutdown' }).catch(() => {});
      await serverGone(ping.pid);
    }
    if (p.deps) {
      await closeOthers();
      try {
        update.swapDeps(update.ROOT);
      } finally {
        openOthers();
      }
    }
    await startServer(opt.dir);
    const c = await client(opt.dir);
    const back = await c.call({ op: 'restore' }, 180000);
    say(`restore: ${back.account.line}`);
    // What came back and what was lost is the restore's own line.
    did.push('holder and server restarted, every session restored');
    if (windowUp && p.deps) launchWindow();
    else if (windowUp) await c.call({ op: 'ask', kind: 'update' });
    windowDid();
    say(`done in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    done();
    process.exit(0);
  }
  if (p.deps) {
    // The window runs from node_modules, which the swap replaces: it closes
    // first and opens again after.
    if (windowUp) await r.c.call({ op: 'ask', kind: 'quit' });
    await closeOthers();
    try {
      update.swapDeps(update.ROOT);
    } catch (e) {
      // The window closed for the swap: it opens again whatever happened.
      say(`deps: the swap failed (${e.message}); the window opens again on what is in place`);
      done(`deps: the swap failed: ${e.message}`);
      if (windowUp) launchWindow();
      openOthers();
      process.exit(1);
    }
    openOthers();
  }
  let c = r?.c;
  if (ping && (p.server || p.deps)) {
    await c.call({ op: 'exit', why: 'update' }).catch(() => {});
    if (!(await serverGone(ping.pid))) {
      say(`server: pid ${ping.pid} did not end in ${GONE_MS / 1000} s; nothing more done`);
      done(`the server (pid ${ping.pid}) did not end in ${GONE_MS / 1000} s; nothing more done`);
      process.exit(1);
    }
    const ts = Date.now();
    let up;
    try {
      up = await startServer(opt.dir, { onWait: () => say('server: waiting for it to come up; it attaches to every terminal first') });
    } catch (e) {
      say(`server: ${e.message}; the window did not start again`);
      done(e.message);
      process.exit(1);
    }
    const secs = ((Date.now() - ts) / 1000).toFixed(1);
    say(`server: back in ${secs} s on the new code, ${up.attached} sessions attached`);
    did.push(`server restarted in ${secs} s, ${up.attached} sessions kept running`);
    c = await client(opt.dir);
  }
  if (windowUp && p.deps) launchWindow();
  else if (windowUp && (p.window || p.page)) await c.call({ op: 'ask', kind: 'update' });
  windowDid();
  say(`done in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  done();
  process.exit(0);
}
// After a crash or a restart nothing may be running; restore and open
// start it.
if (['restore', 'open', 'shell'].includes(cmd)) await client(opt.dir).then((x) => x.close(), () => startServer(opt.dir));

const c = await client(opt.dir);
let r;
switch (cmd) {
  case 'spawn': {
    const root = opt.root || scratchRoot();
    const l = launch({ root, id: opt.id, configDir: opt.config, extraSettings: opt.settings });
    r = await c.call({ op: 'spawn', ...l, cols: Number(opt.cols || 120), rows: Number(opt.rows || 40) });
    console.log(JSON.stringify({ root, session: r.session }));
    break;
  }
  case 'open':
    r = await c.call({ op: 'open', id: opt.id, seat: opt.seat || process.env.CLAUDE_CONFIG_DIR, cwd: path.resolve(opt.cwd || '.'), resume: opt.resume, name: opt.name, prompt: opt.prompt }, 30000);
    console.log(JSON.stringify({ ...r.session, dir: opt.dir }));
    break;
  case 'shell':
    r = await c.call({ op: 'shell', id: opt.id, cwd: path.resolve(opt.cwd || '.') });
    console.log(JSON.stringify({ ...r.session, dir: opt.dir }));
    break;
  case 'list':
    console.log(JSON.stringify((await c.call({ op: 'list' })).sessions, null, 1));
    break;
  case 'screen':
    printScreen(await c.call({ op: 'screen', id: opt.id, settle: true }));
    break;
  case 'capture': {
    // Saves the screen as a classifier fixture. Fixtures are committed: capture
    // scratch sessions only, and read the file before adding it.
    const { screen } = await c.call({ op: 'screen', id: opt.id, settle: true });
    const { bells, out, ...kept } = screen;
    const file = new URL(`./test/fixtures/${opt.name}.json`, import.meta.url);
    fs.writeFileSync(file, JSON.stringify(kept, null, 1) + '\n');
    console.log(file.pathname);
    break;
  }
  case 'keys':
    await c.call({ op: 'keys', id: opt.id, data: JSON.parse(opt.data) });
    break;
  case 'reply':
  case 'answer':
  case 'pick':
  case 'trust': {
    const params = { text: opt.text, choice: opt.choice, option: opt.option && Number(opt.option), path: opt.path };
    r = await c.call({ op: 'act', id: opt.id, kind: cmd, params }, 60000);
    const { before, after, at, ...rest } = r.result;
    console.log(JSON.stringify(rest));
    break;
  }
  case 'kill':
    await c.call({ op: 'kill', id: opt.id });
    break;
  case 'restart': {
    r = await c.call({ op: 'restart', id: opt.id, sessionId: opt.session, force: !!opt.force }, RESTART_MAX_MS + 10000);
    console.log(JSON.stringify(r.result));
    c.close();
    process.exit(r.result.outcome === 'restarted' ? 0 : 1);
  }
  case 'stop':
    await c.call({ op: 'holder-shutdown' });
    break;
  case 'restore':
    r = await c.call({ op: 'restore', ids: opt.ids?.split(',') }, 180000);
    for (const x of r.results) console.log(JSON.stringify(x));
    console.log(r.account.line);
    break;
  default:
    console.error(`unknown command: ${cmd}`);
    process.exit(2);
}
c.close();
