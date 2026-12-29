// Cmd and Opt as this machine's keyboard has them, for what the window says of
// its keys: Super and Alt on Linux. Comments, the key log and the README's
// tables use the Mac's names for both. The page gets the platform from
// app/preload.cjs.
const linux = (globalThis.process?.platform ?? globalThis.desk?.platform) === 'linux';
export const CMD = linux ? 'Super' : 'Cmd';
export const OPT = linux ? 'Alt' : 'Opt';
