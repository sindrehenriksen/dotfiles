#!/usr/bin/env node
// Command-line driver for the server. State dir from --dir.
//
//   cli.mjs serve  --dir D                      start the server (and holder)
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
import fs from 'node:fs';
import { client, startServer } from './lib/client.mjs';
import { launch, scratchRoot } from './measure/scratch.mjs';

const [cmd, ...rest] = process.argv.slice(2);
const opt = {};
for (let i = 0; i < rest.length; i++) {
  if (rest[i].startsWith('--')) opt[rest[i].slice(2)] = rest[i + 1], i++;
}
if (!opt.dir) {
  console.error('--dir is required');
  process.exit(2);
}

function printScreen(r) {
  const { screen, state } = r;
  for (const [i, l] of screen.lines.entries()) console.log(String(i).padStart(2), '|' + l);
  console.log(`cursor ${screen.cursor.x},${screen.cursor.y} buffer ${screen.buffer} bells ${screen.bells} title ${JSON.stringify(screen.title)}`);
  console.log(JSON.stringify(state));
}

if (cmd === 'serve') {
  console.log(JSON.stringify(await startServer(opt.dir)));
  process.exit(0);
}
// After a crash or a restart nothing may be running; restore starts it.
if (cmd === 'restore') await client(opt.dir).then((x) => x.close(), () => startServer(opt.dir));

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
    break;
  default:
    console.error(`unknown command: ${cmd}`);
    process.exit(2);
}
c.close();
