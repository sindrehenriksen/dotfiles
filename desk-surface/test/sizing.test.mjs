import test from 'node:test';
import assert from 'node:assert/strict';
import { sizing } from '../lib/sizing.mjs';

const tick = () => new Promise((r) => setTimeout(r, 5));
function terminal(cols, rows) {
  const z = { cols, rows };
  const seen = [];
  const s = sizing({
    size: () => ({ ...z }),
    resize: async (c, r) => {
      Object.assign(z, { cols: c, rows: r });
      seen.push(`${c}x${r}`);
      await tick();
    },
  });
  return { s, seen, now: () => `${z.cols}x${z.rows}` };
}
const narrower = ({ cols, rows }) => ({ cols: cols - 1, rows });
const taller = ({ cols, rows }) => ({ cols, rows: rows + 100 });

test('two that borrow the size at once each take the terminal at its own', async () => {
  const t = terminal(100, 40);
  await Promise.all([t.s.borrow(narrower, tick), t.s.borrow(taller, tick), t.s.borrow(narrower, tick)]);
  assert.deepEqual(t.seen, ['99x40', '100x40', '100x140', '100x40', '99x40', '100x40']);
});

test('a window that sizes it meanwhile has its size stand, also when it is the borrowed one', async () => {
  for (const [cols, rows] of [[87, 13], [99, 40], [100, 40]]) {
    const t = terminal(100, 40);
    const b = t.s.borrow(narrower, () => tick().then(tick));
    await tick();
    await t.s.ask({ cols, rows });
    await b;
    assert.equal(t.now(), `${cols}x${rows}`);
  }
});

test('one that fails gives the size back and lets the next in', async () => {
  const t = terminal(100, 40);
  await assert.rejects(t.s.borrow(taller, () => Promise.reject(new Error('no'))), /no/);
  assert.equal(t.now(), '100x40');
  assert.equal(await t.s.borrow(taller, async () => t.now()), '100x140');
  assert.equal(t.now(), '100x40');
  assert.equal(await t.s.ask({ cols: 100, rows: 40 }), false);
});
