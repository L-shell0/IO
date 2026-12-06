// Review and signing page on 127.0.0.1. Every API call needs the operator token printed at start,
// so a process that merely reaches the port cannot approve claims.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { loadRegistry } from './claims.js';

const STATIC = {
  '/': ['page/index.html', 'text/html; charset=utf-8'],
  '/page.js': ['page/page.js', 'text/javascript'],
  '/wallet-payload.js': ['page/wallet-payload.js', 'text/javascript'],
};

async function body(req) {
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 4096) throw new Error('request too large');
  }
  return text ? JSON.parse(text) : {};
}

export function reviewServer(payroll, token = randomBytes(24).toString('base64url')) {
  const expected = Buffer.from(token);
  const server = http.createServer(async (req, res) => {
    const send = (status, type, content) => {
      res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' });
      res.end(content);
    };
    const json = (status, value) => send(status, 'application/json', JSON.stringify(value));
    try {
      const { port } = server.address();
      const host = req.headers.host;
      if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(host) || (req.headers.origin !== undefined && req.headers.origin !== `http://${host}`)) {
        return json(403, { error: 'forbidden' });
      }
      if (req.method === 'GET' && Object.hasOwn(STATIC, req.url)) {
        const [file, type] = STATIC[req.url];
        return send(200, type, readFileSync(new URL(file, import.meta.url)));
      }
      const given = Buffer.from(String(req.headers['x-operator'] ?? ''));
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) return json(401, { error: 'operator token required' });
      if (req.method === 'GET' && req.url === '/api/claims') {
        return json(200, { treasury: loadRegistry(payroll.registryPath).treasury, claims: payroll.list() });
      }
      const match = /^\/api\/claims\/([0-9a-f-]{36})\/(approve|reject|prepare|submitted|wallet-error|release|confirm)$/.exec(req.url);
      if (req.method !== 'POST' || !match) return json(404, { error: 'not found' });
      const [, id, action] = match;
      const input = await body(req);
      const actions = {
        approve: () => payroll.approve(id, input.expected),
        reject: () => payroll.reject(id),
        prepare: () => payroll.prepare(id),
        submitted: () => payroll.submitted(id, input.txHash),
        'wallet-error': () => payroll.walletError(id, input.message),
        release: () => payroll.release(id),
        confirm: () => payroll.confirm(id),
      };
      return json(200, await actions[action]());
    } catch (error) {
      return json(400, { error: error.message });
    }
  });
  return { server, token };
}

export const listen = (server, port) => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(port, '127.0.0.1', () => resolve(server.address().port));
});
