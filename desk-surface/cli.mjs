#!/usr/bin/env node
// Command-line driver for the server. State dir from --dir, else
// ~/.local/state/desk-surface (under $XDG_STATE_HOME when set).
//
//   cli.mjs serve  --dir D                      start the server (and holder)
//   cli.mjs open   --dir D --cwd C [--seat S] [--resume ID] [--name N] [--id X]
//                                               a Claude Code session, started as
//                                               a terminal on this seat starts one;
//                                               the seat defaults to $CLAUDE_CONFIG_DIR
//   cli.mjs shell  --dir D [--cwd C] [--id X]   a plain shell in a place
//   cli.mjs spawn  --dir D --id X --config C [--settings F] [--root R]
//                                               a scratch Claude Code session
//   cli.mjs list   --dir D
//   cli.mjs screen --dir D --id X               screen text and its reading
//   cli.mjs reply  --dir D --id X --text T      type T in the prompt box, submit
//   cli.mjs answer --dir D --id X --choice allow|deny
//   cli.mjs pick   --dir D --id X --option N    pick option N in a choice dialog
//   cli.mjs keys   --dir D --id X --data JSON   raw keystrokes (a JSON string)
//   cli.mjs kill   --dir D --id X               hang up one session
//   cli.mjs stop   --dir D                      end every session and the holder
//   cli.mjs restore --dir D [--ids X,Y]         bring back what the restore file
//                                               has and the holder does not,
//                                               unsent text included
//   cli.mjs log    --dir D [--n 40]             the last events, one per line
import fs from 'node:fs';
import path from 'node:path';
import { client, startServer, defaultDir } from './lib/client.mjs';
import { tail, format, logFile } from './lib/log.mjs';
import { launch, scratchRoot } from './measure/scratch.mjs';

const [cmd, ...rest] = process.argv.slice(2);
const opt = {};
for (let i = 0; i < rest.length; i++) {
  if (rest[i].startsWith('--')) opt[rest[i].slice(2)] = rest[i + 1], i++;
}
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

if (cmd === 'log') {
  for (const e of tail(logFile(opt.dir), Number(opt.n || 40))) console.log(format(e));
  process.exit(0);
}
if (cmd === 'serve') {
  console.log(JSON.stringify(await startServer(opt.dir)));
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
    r = await c.call({ op: 'open', id: opt.id, seat: opt.seat || process.env.CLAUDE_CONFIG_DIR, cwd: path.resolve(opt.cwd || '.'), resume: opt.resume, name: opt.name }, 30000);
    console.log(JSON.stringify(r.session));
    break;
  case 'shell':
    r = await c.call({ op: 'shell', id: opt.id, cwd: path.resolve(opt.cwd || '.') });
    console.log(JSON.stringify(r.session));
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
