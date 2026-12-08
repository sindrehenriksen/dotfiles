// Newline-delimited JSON over Unix sockets, shared by holder, server and
// client. Kept tiny on purpose: the holder imports it, and the holder is the
// part that should almost never change.
import net from 'node:net';
import fs from 'node:fs';

export function lines(socket, onMessage) {
  let buf = '';
  socket.setEncoding('utf8');
  socket.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      onMessage(msg);
    }
  });
}

export function send(socket, msg) {
  if (!socket.destroyed) socket.write(JSON.stringify(msg) + '\n');
}

// Whether something listens on the socket now.
export function answers(path) {
  return new Promise((resolve) => {
    const s = net.createConnection(path);
    s.once('connect', () => (s.destroy(), resolve(true)));
    s.once('error', () => resolve(false));
  });
}

// Listens with mode 0600 from the first instant: the umask is narrowed before
// bind, so there is no window where another user could connect. A socket
// that answers is another process's and is never taken over (the error's
// code is EINUSE); one that does not is left from a process that died.
export async function listen(path, onConnection) {
  if (await answers(path)) throw Object.assign(new Error(`already listening: ${path}`), { code: 'EINUSE' });
  try {
    fs.unlinkSync(path);
  } catch {}
  const old = process.umask(0o177);
  const server = net.createServer(onConnection);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, () => {
      process.umask(old);
      fs.chmodSync(path, 0o600);
      resolve(server);
    });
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
