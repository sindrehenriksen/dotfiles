// Newline-delimited JSON over Unix sockets, for the server, the window and
// the clients: lib/wire.mjs with a line reader that stays linear in a
// line's length. A ring the holder sends on attach is one line of up to
// 8 MB of output, more once JSON-escaped, arriving in 8 KB reads; wire.mjs's
// reader appends each read and searches the whole buffer for its newline
// again, which copies and scans the line once per read, quadratic in its
// length (about half a second for one full ring, and the server attaches to
// every ring the holder has before it answers).
//
// wire.mjs keeps its own reader because the holder loads that file: any
// change to it reads as a holder change, whose update restarts every
// session (lib/update.mjs). The holder only reads short requests. Fold the
// two together the next time the holder changes for its own reasons.
import net from 'node:net';
import { send, listen, answers } from './wire.mjs';

export { send, listen, answers };

export function lines(socket, onMessage) {
  // The reads since the last newline, joined only once one arrives.
  let parts = [];
  socket.setEncoding('utf8');
  socket.on('data', (chunk) => {
    let start = 0;
    let i;
    while ((i = chunk.indexOf('\n', start)) >= 0) {
      parts.push(chunk.slice(start, i));
      const line = parts.join('');
      parts = [];
      start = i + 1;
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      onMessage(msg);
    }
    if (start < chunk.length) parts.push(start ? chunk.slice(start) : chunk);
  });
}

// One request, one reply, matched by a sequence number.
export function connect(path) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(path);
    const pending = new Map();
    const listeners = new Set();
    let seq = 0;
    socket.once('error', reject);
    socket.once('connect', () => {
      socket.off('error', reject);
      socket.on('error', () => {});
      lines(socket, (msg) => {
        if (msg.re != null && pending.has(msg.re)) {
          const { resolve: res } = pending.get(msg.re);
          pending.delete(msg.re);
          res(msg);
        } else {
          for (const l of listeners) l(msg);
        }
      });
      socket.on('close', () => {
        for (const { reject: rej } of pending.values()) rej(new Error('socket closed'));
        pending.clear();
      });
      resolve({
        socket,
        request(msg, timeoutMs = 30000) {
          const id = ++seq;
          return new Promise((res, rej) => {
            const t = setTimeout(() => {
              pending.delete(id);
              rej(new Error(`timeout: ${msg.op}`));
            }, timeoutMs);
            pending.set(id, {
              resolve: (m) => (clearTimeout(t), res(m)),
              reject: (e) => (clearTimeout(t), rej(e)),
            });
            send(socket, { ...msg, seq: id });
          });
        },
        onEvent(fn) {
          listeners.add(fn);
        },
        close() {
          socket.end();
        },
      });
    });
  });
}
