// Which stopped terminals come back by themselves, in what order, and what
// the window says of the rest. Pure, for the tests; the server carries it
// out (server.mjs, bringBack).
//
// A terminal is stopped when the restore file has it and the holder does not.
// It comes back by itself when the machine restarted since it last ran
// (`ranAt`, the server's last sign of life with it, is before `boot`), once
// per start of the machine (`autoTried`). Any other way of stopping (the
// holder died, `cli.mjs stop`) only offers it, since a crash that restores
// itself can loop. One whose session a process still holds is left alone.
import path from 'node:path';
import { comesBack, lostOf, nameOf } from './restore.mjs';

function cause(rec, boot) {
  if (rec.stoppedBy) return ['offered', rec.stoppedBy];
  if (rec.ranAt == null) return ['offered', 'unknown'];
  if (rec.ranAt >= boot) return ['offered', 'holder'];
  if (rec.autoTried >= boot) return ['offered', 'tried'];
  return ['auto', 'restart'];
}

// Places as the window orders them: 1 to 9, 0 (the tenth), 11 and up.
const placeRank = (slot) => (slot == null ? Infinity : slot === 0 ? 10 : slot);

// [{ id, how: 'auto' | 'offered' | 'elsewhere', why }] for every stopped
// terminal: the staged one first, then the one typed into, then the pinned,
// then the rest, each group by place. `running` and `elsewhere` are sets of
// desk ids.
export function plan({ records, boot, running = new Set(), elsewhere = new Set(), stage = null, typing = null, pinned = [] }) {
  const group = (id) => (id === stage ? 0 : id === typing ? 1 : pinned.includes(id) ? 2 : 3);
  return Object.values(records)
    .filter((r) => !running.has(r.id) && comesBack(r))
    .sort((a, b) => group(a.id) - group(b.id) || placeRank(a.slot) - placeRank(b.slot))
    .map((r) => {
      const [how, why] = elsewhere.has(r.id) ? ['elsewhere', 'elsewhere'] : cause(r, boot);
      return { id: r.id, how, why };
    });
}

// The terminal program a process runs in, by its parents in `table`
// (lib/claude.mjs, processTable); null where none is one we know.
const HOSTS = { ghostty: 'Ghostty', iTerm2: 'iTerm', Terminal: 'Terminal' };
export function hostOf(pid, table) {
  const byPid = new Map(table.map((p) => [p.pid, p]));
  const seen = new Set();
  for (let p = byPid.get(pid); p && !seen.has(p.pid); p = byPid.get(p.ppid)) {
    seen.add(p.pid);
    const name = HOSTS[path.basename(p.comm)];
    if (name) return name;
  }
  return null;
}

export const elsewhereIn = (host) => `running ${host ? `in ${host}` : 'outside the desk'}`;

// The window's line over the stopped terminals: `gone` is
// [{ rec, back, host }], `back` one of 'waiting', 'coming', 'stopped',
// 'failed' or 'elsewhere' (server.mjs, goneCard).
export function goneLine(gone) {
  if (!gone.length) return null;
  const s = (n) => (n === 1 ? 'terminal' : 'terminals');
  const coming = gone.filter((x) => x.back === 'coming' || x.back === 'waiting');
  if (coming.length) return `Bringing back ${coming.length} ${s(coming.length)} that stopped…`;
  const there = gone.filter((x) => x.back === 'elsewhere');
  const here = gone.filter((x) => x.back !== 'elsewhere');
  const said = there.map((x) => `${nameOf(x.rec)} is ${elsewhereIn(x.host)}; once it has ended there, click its card to bring it back.`);
  if (here.length) {
    const lost = here.map((x) => [x.rec, lostOf(x.rec)]).filter(([, l]) => l).map(([rec, l]) => `${nameOf(rec)}: ${l}`);
    const saved = here.filter((x) => x.rec.unsent || x.rec.unrestored).map((x) => nameOf(x.rec));
    said.unshift(
      [
        `${here.length} ${s(here.length)} stopped.`,
        lost.length ? `Lost: ${lost.join('; ')}.` : 'Nothing lost.',
        saved.length ? `Unsent text is saved for ${saved.join(', ')} and goes back.` : null,
        `Click here, or Cmd + r on a stopped one, to bring ${here.length === 1 ? 'it' : 'them'} back.`,
      ]
        .filter(Boolean)
        .join(' '),
    );
  }
  return said.join(' ');
}
