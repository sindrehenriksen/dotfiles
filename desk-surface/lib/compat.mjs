// What the server and the window's page must agree on for a terminal to be
// drawn right: how wide each character is (the xterm.js packages and the
// width add-on, which both load), the messages between them, anything the
// page reads from the server. COMPAT goes up by one with any change on one
// side that the other has to follow.
//
// The server and the page each declare it: the server in its ping, the page
// to the window as it loads, which passes it on with each poll. New server
// code applies on its own, without the page, only while the running page
// declares the COMPAT that code has (lib/update.mjs, auto), and a window
// whose page and server declare different ones says so in its update line
// (lib/update.mjs, mismatch) rather than drawing wrong.
export const COMPAT = 5;

// The package versions COMPAT was last set for, which a width change comes
// with: test/update.test.mjs fails when the lockfile moves one of them
// (lib/update.mjs, contract), until COMPAT goes up and this is set anew.
// A change to the messages has no such test, and rests on raising COMPAT.
export const PACKAGES = {
  '@xterm/addon-unicode-graphemes': '0.4.0',
  '@xterm/headless': '6.0.0',
  '@xterm/xterm': '6.0.0',
};
