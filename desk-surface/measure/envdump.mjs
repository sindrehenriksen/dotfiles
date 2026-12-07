#!/usr/bin/env node
// A SessionStart hook for measure/startup.mjs: writes what the Claude Code
// process it runs under was given, without a secret value in it: every
// environment variable's name with a short hash of its value, and that
// process's command line, to <dir>/env-<session id>.json.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const dir = process.argv[2];
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => (input += c));
process.stdin.on('end', () => {
  try {
    const { session_id: sid } = JSON.parse(input);
    const hash = (v) => crypto.createHash('sha256').update(v).digest('hex').slice(0, 12);
    const env = Object.fromEntries(Object.entries(process.env).sort().map(([k, v]) => [k, hash(v)]));
    // The hook runs under a shell Claude Code starts; its parent is Claude
    // Code.
    const ps = (pid, f) => execFileSync('/bin/ps', ['-o', `${f}=`, '-p', String(pid)], { encoding: 'utf8' }).trim();
    let pid = process.ppid;
    let command = ps(pid, 'command');
    for (let i = 0; i < 3 && !/claude/.test(command.split(' ')[0]); i++) {
      pid = Number(ps(pid, 'ppid'));
      command = ps(pid, 'command');
    }
    const parent = ps(Number(ps(pid, 'ppid')), 'command');
    fs.writeFileSync(path.join(dir, `env-${sid}.json`), JSON.stringify({ env, command, parent }, null, 1));
  } catch (e) {
    fs.writeFileSync(path.join(dir, `env-error-${Date.now()}.txt`), String(e));
  }
});
