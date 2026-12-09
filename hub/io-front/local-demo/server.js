// Loopback-only local demo server for IO (Screening -> Onboarding).
// NEVER deploy this server or folder to a public host.
// Binds strictly to 127.0.0.1 and proxies only to local 127.0.0.1 store ports.
import { createServer, request as httpRequest } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT_DIR = resolve(fileURLToPath(new URL('.', import.meta.url)));
const LOOPBACK = '127.0.0.1';
const MAX_BODY_BYTES = 16 * 1024;
const MAX_UPSTREAM_BYTES = 256 * 1024;

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
});

const STATIC_FILES = new Set(['index.html', 'styles.css', 'app.js', 'state.js']);

function sendJson(res, status, body, headers = {}) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(JSON.stringify(body));
}

function readBoundedBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.byteLength;
      if (total > maxBytes) {
        req.resume();
        return rejectBody(Object.assign(new Error('request body too large'), { status: 413 }));
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks)));
    req.on('error', rejectBody);
  });
}

function proxyLoopback({ port, method, path, bodyBuf, paymentSignature, timeoutMs = 45_000 }) {
  return new Promise((resolveProxy, rejectProxy) => {
    const headers = {
      'user-agent': 'IO-Local-Demo/0.1',
    };
    if (bodyBuf && bodyBuf.length > 0) {
      headers['content-type'] = 'application/json';
      headers['content-length'] = String(bodyBuf.length);
    }
    if (typeof paymentSignature === 'string' && paymentSignature.trim()) {
      headers['payment-signature'] = paymentSignature.trim();
    }

    const req = httpRequest({
      hostname: LOOPBACK,
      port,
      method,
      path,
      headers,
      timeout: timeoutMs,
    }, (upstreamRes) => {
      const chunks = [];
      let total = 0;
      upstreamRes.on('data', (chunk) => {
        total += chunk.byteLength;
        if (total > MAX_UPSTREAM_BYTES) {
          upstreamRes.destroy();
          return rejectProxy(new Error('upstream response too large'));
        }
        chunks.push(chunk);
      });
      upstreamRes.on('end', () => {
        const outHeaders = {};
        if (upstreamRes.headers['payment-required']) {
          outHeaders['payment-required'] = upstreamRes.headers['payment-required'];
        }
        if (upstreamRes.headers['payment-response']) {
          outHeaders['payment-response'] = upstreamRes.headers['payment-response'];
        }
        resolveProxy({
          status: upstreamRes.statusCode ?? 502,
          headers: outHeaders,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
      upstreamRes.on('error', rejectProxy);
    });

    req.on('timeout', () => {
      req.destroy(new Error('local store request timed out'));
    });
    req.on('error', rejectProxy);
    if (bodyBuf && bodyBuf.length > 0) req.write(bodyBuf);
    req.end();
  });
}

export function createLocalDemoServer({
  screeningPort = Number(process.env.SCREENING_PORT ?? 4021),
  onboardingPort = Number(process.env.ONBOARDING_PORT ?? 4022),
  rootDir = ROOT_DIR,
} = {}) {
  return createServer({ requestTimeout: 50_000, headersTimeout: 10_000 }, async (req, res) => {
    try {
      const urlPath = (req.url ?? '/').split('?')[0];

      // 1. Local store health probe (127.0.0.1 only)
      if (req.method === 'GET' && urlPath === '/api/health') {
        const probe = async (port, method, path) => {
          try {
            const r = await proxyLoopback({ port, method, path, timeoutMs: 2000 });
            return { reachable: true, status: r.status, port };
          } catch {
            return { reachable: false, status: 0, port };
          }
        };
        const [screening, onboarding] = await Promise.all([
          probe(screeningPort, 'GET', '/health'),
          probe(onboardingPort, 'GET', '/onboard'),
        ]);
        return sendJson(res, 200, {
          mode: 'local-demo',
          loopback_only: true,
          stores: { screening, onboarding },
        });
      }

      // 2. Proxy POST /api/screen -> 127.0.0.1:screeningPort/screen
      if (req.method === 'POST' && urlPath === '/api/screen') {
        const bodyBuf = await readBoundedBody(req);
        const upstream = await proxyLoopback({
          port: screeningPort,
          method: 'POST',
          path: '/screen',
          bodyBuf,
          paymentSignature: req.headers['payment-signature'],
        });
        res.writeHead(upstream.status, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          ...upstream.headers,
        });
        return res.end(upstream.body);
      }

      // 3. Proxy POST /api/onboard -> 127.0.0.1:onboardingPort/onboard
      if (req.method === 'POST' && urlPath === '/api/onboard') {
        const bodyBuf = await readBoundedBody(req);
        const upstream = await proxyLoopback({
          port: onboardingPort,
          method: 'POST',
          path: '/onboard',
          bodyBuf,
          paymentSignature: req.headers['payment-signature'],
        });
        res.writeHead(upstream.status, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          ...upstream.headers,
        });
        return res.end(upstream.body);
      }

      // 4. Static local-demo assets (strict allowlist, zero path traversal)
      if (req.method === 'GET') {
        const fileName = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
        if (!STATIC_FILES.has(fileName)) {
          return sendJson(res, 404, { error: 'not found' });
        }
        const content = await readFile(join(rootDir, fileName));
        res.writeHead(200, {
          'content-type': MIME_TYPES[extname(fileName)] ?? 'application/octet-stream',
          'cache-control': 'no-store',
        });
        return res.end(content);
      }

      return sendJson(res, 405, { error: 'method not allowed' });
    } catch (err) {
      const status = err?.status ?? 502;
      return sendJson(res, status, {
        error: status === 413 ? 'request body too large' : 'local_store_unreachable',
        reason: status === 413 ? err.message : 'Ensure the local store is running on 127.0.0.1',
      });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.DEMO_PORT ?? 4080);
  const screeningPort = Number(process.env.SCREENING_PORT ?? 4021);
  const onboardingPort = Number(process.env.ONBOARDING_PORT ?? 4022);
  const server = createLocalDemoServer({ screeningPort, onboardingPort });
  server.listen(port, LOOPBACK, () => {
    console.log(
      `IO local-demo listening on http://${LOOPBACK}:${port} `
      + `(screening=127.0.0.1:${screeningPort}, onboarding=127.0.0.1:${onboardingPort})`,
    );
  });
}
