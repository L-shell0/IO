// Two doors. The HTTP API on 127.0.0.1 serves agents (bearer token, no way to approve anything).
// The admin channel is a Unix socket inside the private data directory, so only the signer user
// (or root) can open it.
import { chmodSync, existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { join } from 'node:path';
import { readPrivate } from './fsutil.js';
import { RequestError } from './engine.js';
import { walletForToken } from './settings.js';

const MAX_BODY = 4096;

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size <= MAX_BODY) chunks.push(chunk);
    });
    req.on('end', () => {
      if (size > MAX_BODY) return reject(new RequestError(413, 'request too large'));
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new RequestError(400, 'body is not valid JSON'));
      }
    });
    req.on('error', reject);
  });
}

export function httpServer(engine, log = () => {}) {
  const server = http.createServer(async (req, res) => {
    const reply = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    try {
      // Browsers are not clients: refuse cross-origin calls and DNS rebinding. Any port is accepted
      // in Host, because an SSH forward may use a different port on the agent's side.
      if (req.headers.origin !== undefined || !/^(127\.0\.0\.1|localhost)(:\d{1,5})?$/.test(req.headers.host ?? '')) {
        return reply(403, { error: 'forbidden' });
      }
      const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
      const wallet = token ? walletForToken(engine.dir, token) : null;
      if (!wallet) return reply(401, { error: 'unauthorized' });
      if (req.method === 'GET' && req.url === '/v1/balance') return reply(200, await engine.balance(wallet));
      if (req.method === 'POST' && req.url === '/v1/payments') return reply(200, await engine.request(wallet, await readBody(req)));
      const match = /^\/v1\/payments\/([0-9a-f-]{36})$/.exec(req.url);
      if (req.method === 'GET' && match) return reply(200, await engine.status(wallet, match[1]));
      return reply(404, { error: 'not found' });
    } catch (error) {
      if (error instanceof RequestError) return reply(error.status, { error: error.message });
      log(`request failed: ${error.message}`);
      return reply(500, { error: 'the signer could not handle the request (see the daemon log)' });
    }
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  return server;
}

export const listenHttp = (server, port) => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(port, '127.0.0.1', () => resolve(server.address().port));
});

async function adminCommand(engine, message) {
  const { command, id } = message;
  if (command === 'list') return engine.list(message.all === true);
  if (command === 'show') return engine.show(id);
  if (command === 'approve') return engine.approve(id, message.expected);
  if (command === 'reject') return engine.reject(id);
  if (command === 'kill') {
    writeFileSync(join(engine.dir, 'KILL'), '', { mode: 0o600 });
    await engine.note('kill switch on');
    return { killSwitch: true };
  }
  if (command === 'resume') {
    if (existsSync(join(engine.dir, 'KILL'))) unlinkSync(join(engine.dir, 'KILL'));
    await engine.note('kill file removed');
    return { killFile: false };
  }
  throw new RequestError(400, 'unknown command');
}

export async function adminServer(engine) {
  const path = join(engine.dir, 'admin.sock');
  if (existsSync(path)) unlinkSync(path);
  const server = net.createServer((socket) => {
    let text = '';
    socket.setEncoding('utf8');
    socket.setTimeout(30_000, () => socket.destroy());
    socket.on('error', () => {});
    socket.on('data', async (chunk) => {
      text += chunk;
      if (text.length > MAX_BODY) return socket.destroy();
      if (!text.includes('\n')) return;
      socket.removeAllListeners('data');
      socket.setTimeout(0);
      let answer;
      try {
        answer = { ok: true, result: await adminCommand(engine, JSON.parse(text.slice(0, text.indexOf('\n')))) };
      } catch (error) {
        answer = { ok: false, error: error.message };
      }
      socket.end(`${JSON.stringify(answer)}\n`);
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, resolve);
  });
  chmodSync(path, 0o600);
  return server;
}

export function adminCall(dir, message) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(join(dir, 'admin.sock'));
    let text = '';
    socket.setEncoding('utf8');
    socket.on('connect', () => socket.write(`${JSON.stringify(message)}\n`));
    socket.on('data', (chunk) => { text += chunk; });
    socket.on('error', reject);
    socket.on('end', () => {
      try {
        const answer = JSON.parse(text);
        if (answer.ok) resolve(answer.result);
        else reject(new Error(answer.error));
      } catch {
        reject(new Error('no answer from the daemon'));
      }
    });
  });
}

// Changes at every Linux boot; empty elsewhere. Process numbers from an earlier boot mean nothing.
function bootId() {
  try {
    return readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
  } catch {
    return '';
  }
}

// One daemon per data directory: two writers would break the ledger and the limits.
export function takeLock(dir) {
  const path = join(dir, 'daemon.lock');
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      writeFileSync(path, `${process.pid} ${bootId()}`, { flag: 'wx', mode: 0o600 });
      return () => unlinkSync(path);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const [owner, boot = ''] = readPrivate(path).split(' ');
      const pid = Number(owner);
      let alive = false;
      try {
        if (boot === bootId() && Number.isInteger(pid) && pid > 0) alive = process.kill(pid, 0);
      } catch (probe) {
        alive = probe.code === 'EPERM';
      }
      if (alive) break;
      unlinkSync(path);
    }
  }
  throw new Error(`another daemon holds ${path}`);
}
