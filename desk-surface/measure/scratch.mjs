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
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

// Variables a scratch session must not inherit from the shell that started
// the harness: another session's identity, a terminal it is not in, another
// seat's config.
const SCRUB = [/^CLAUDE/, /^__CLAUDE/, /^ANTHROPIC_/, /^DESK_/, /^__DESK/, /^GHOSTTY_/, /^TERM_PROGRAM/, /^TERMINFO$/, /^TMUX/, /^ITERM/];

export function scratchRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'desk-surface-'));
}

export function claudeBinary() {
  // The shell function wraps the binary; the harness runs the binary itself.
  return execFileSync('/bin/sh', ['-c', 'command -v claude'], { encoding: 'utf8' }).trim() || 'claude';
}

export function launch({ root, id, configDir = process.env.CLAUDE_CONFIG_DIR, extraSettings, model = 'haiku', permissionMode = 'default', args = [], sessionId = randomUUID() }) {
  const cwd = path.join(root, id);
  fs.mkdirSync(cwd, { recursive: true });
  const state = path.join(root, '.state');
  fs.mkdirSync(state, { recursive: true });

  const settings = extraSettings ? JSON.parse(fs.readFileSync(extraSettings, 'utf8')) : {};
  settings.remoteControlAtStartup = false;
  const settingsFile = path.join(root, `${id}.settings.json`);
  fs.writeFileSync(settingsFile, JSON.stringify(settings), { mode: 0o600 });

  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!SCRUB.some((re) => re.test(k))) env[k] = v;
  }
  Object.assign(env, {
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    CLAUDE_CONFIG_DIR: configDir,
    CLAUDE_CODE_NO_FLICKER: '1',
    XDG_STATE_HOME: state,
    CLAUDE_SESSION_STORE: path.join(state, 'session-events'),
    CLAUDE_SESSION_RECORDER_LOG: path.join(state, 'session-recorder.log'),
    DESK_QUEUE_DIR: path.join(state, 'session-queue'),
  });

  return {
    id,
    file: claudeBinary(),
    args: ['--settings', settingsFile, '--model', model, '--permission-mode', permissionMode, '-n', `desk-surface-${id}`, '--session-id', sessionId, ...args],
    cwd,
    env,
  };
}
