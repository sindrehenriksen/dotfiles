// A terminal's size when two have a say in it: a window, which gives it one,
// and the server, which borrows another for a moment to have the program
// draw its screen again (server.mjs: redraw, tallBox). One borrower at a
// time, since a second would take the first one's size for the terminal's
// own; and what a window asks for meanwhile is what it goes back to.
// `size()` gives { cols, rows } now, `resize(cols, rows)` sets them.
export function sizing({ size, resize }) {
  let last = Promise.resolve();
  let borrowed = false;
  let asked = null;
  const set = async ({ cols, rows }) => {
    const now = size();
    if (now.cols === cols && now.rows === rows) return false;
    await resize(cols, rows);
    return true;
  };
  return {
    // A window's size. Resolves to whether it was a change.
    ask(z) {
      if (borrowed) asked = z;
      return set(z);
    },
    // Runs `during` at the size `to(own)` gives.
    borrow(to, during) {
      const run = last.then(async () => {
        const own = size();
        borrowed = true;
        asked = null;
        try {
          await set(to(own));
          return await during();
        } finally {
          borrowed = false;
          await set(asked ?? own);
        }
      });
      last = run.catch(() => {});
      return run;
    },
  };
}
