// Scratch Claude Code sessions for the measurements: each in a fresh
// directory under one temp root, on a given config dir (the seat), cheapest
// model, prompting for permissions, with Remote Control off so scratch
// sessions do not show up on other devices, and a session id chosen up
// front (the restore file and the cards' transcript reading need it).
//
// Hooks and the status line run as configured on the seat. The hooks in this
// repo write session state under ~/.local/state; the variables below point
// that state into the temp root, so scratch sessions never appear in the
// real session list or get offered for reopening.
//
// With `shell`, the session starts as hosted sessions do (lib/launch.mjs):
// the owner's interactive login shell runs `claude`, wrapper and all. The
// wrapper passes the account's own settings file with `--settings`, and a
// second `--settings` replaces the first whole, so the scratch settings
// file then carries that file's content too (named by the same variable
// the wrapper reads) with Remote Control turned off on top.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { baseEnv, viaShell } from '../lib/launch.mjs';

export function scratchRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'desk-surface-'));
}

export function claudeBinary() {
  // The shell function wraps the binary; the harness runs the binary itself.
  return execFileSync('/bin/sh', ['-c', 'command -v claude'], { encoding: 'utf8' }).trim() || 'claude';
}

// The settings file the owner's wrapper passes for this seat's account.
function wrapperSettings(configDir) {
  const file = /\/\.claude-work(?:-\d+)?\/?$/.test(configDir) ? process.env.CLAUDE_WORK_SETTINGS : process.env.CLAUDE_PERSONAL_SETTINGS;
  return file ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
}

export function launch({ root, id, configDir = process.env.CLAUDE_CONFIG_DIR, extraSettings, model = 'haiku', permissionMode = 'default', args = [], sessionId = randomUUID(), shell = null }) {
  const cwd = path.join(root, id);
  fs.mkdirSync(cwd, { recursive: true });
  const state = path.join(root, '.state');
  fs.mkdirSync(state, { recursive: true });

  const settings = { ...(shell ? wrapperSettings(configDir) : {}), ...(extraSettings ? JSON.parse(fs.readFileSync(extraSettings, 'utf8')) : {}) };
  settings.remoteControlAtStartup = false;
  const settingsFile = path.join(root, `${id}.settings.json`);
  fs.writeFileSync(settingsFile, JSON.stringify(settings), { mode: 0o600 });

  // The binary started directly has no login shell to set PATH.
  const env = { ...baseEnv(), PATH: process.env.PATH };
  Object.assign(env, {
    CLAUDE_CONFIG_DIR: configDir,
    CLAUDE_CODE_NO_FLICKER: '1',
    XDG_STATE_HOME: state,
    CLAUDE_SESSION_STORE: path.join(state, 'session-events'),
    CLAUDE_SESSION_RECORDER_LOG: path.join(state, 'session-recorder.log'),
    DESK_QUEUE_DIR: path.join(state, 'session-queue'),
  });

  const own = ['--settings', settingsFile, '--model', model, '--permission-mode', permissionMode, '-n', `desk-surface-${id}`, '--session-id', sessionId, ...args];
  return { id, ...(shell ? viaShell(shell, own) : { file: claudeBinary(), args: own }), cwd, env };
}
