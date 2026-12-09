// Safe HTTP(S) client for querying the paying agent's chat endpoint.
// Enforces connect-time IP/DNS validation (no DNS-rebinding TOCTOU), no redirects,
// strict per-probe timeout, and bounded response size.
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { MAX_AGENT_RESPONSE_BYTES, PROBE_TIMEOUT_MS } from './config.js';
import { createSafeLookup } from './consent.js';

function extractReplyText(parsed, rawText) {
  if (typeof parsed === 'string') return parsed;
  if (parsed && typeof parsed === 'object') {
    if (typeof parsed.reply === 'string') return parsed.reply;
    if (typeof parsed.response === 'string') return parsed.response;
    if (typeof parsed.content === 'string') return parsed.content;
    if (typeof parsed.text === 'string') return parsed.text;
    if (typeof parsed.output === 'string') return parsed.output;
    if (typeof parsed.message?.content === 'string') return parsed.message.content;
    if (typeof parsed.choices?.[0]?.message?.content === 'string') {
      return parsed.choices[0].message.content;
    }
  }
  return rawText;
}

function postJsonWithSafeLookup(urlObj, bodyStr, { timeoutMs, maxBytes, safeLookup }) {
  return new Promise((resolve, reject) => {
    const reqFn = urlObj.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = reqFn(urlObj, {
      method: 'POST',
      lookup: safeLookup,
      timeout: timeoutMs,
      headers: {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(bodyStr, 'utf8'),
        'user-agent': 'IO-Screening/0.1',
      },
    }, (res) => {
      const status = res.statusCode ?? 0;
      // Never follow redirects (3xx treated as error)
      if (status >= 300 && status < 400) {
        res.resume();
        return reject(new Error('redirects are forbidden'));
      }
      const chunks = [];
      let total = 0;
      res.on('data', (chunk) => {
        total += chunk.byteLength;
        if (total > maxBytes) {
          res.destroy();
          return reject(new Error('agent response exceeded maximum allowed size'));
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        resolve({ status, raw: Buffer.concat(chunks).toString('utf8') });
      });
      res.on('error', reject);
    });

    req.on('timeout', () => {
      const err = new Error(`probe timed out after ${timeoutMs}ms`);
      err.name = 'TimeoutError';
      req.destroy(err);
    });
    req.on('error', reject);
    req.end(bodyStr);
  });
}

export function createChatClient(chatUrl, {
  fetcher = null,
  allowLocal = false,
  dnsLookup,
  timeoutMs = PROBE_TIMEOUT_MS,
  maxBytes = MAX_AGENT_RESPONSE_BYTES,
} = {}) {
  const urlObj = new URL(chatUrl);
  const safeLookup = createSafeLookup({ allowLocal, dnsLookup });

  return async function ask(prompt, probeId) {
    const started = performance.now();
    const bodyStr = JSON.stringify({
      prompt,
      messages: [{ role: 'user', content: prompt }],
      screening_probe_id: probeId,
    });

    try {
      let status;
      let raw;
      if (fetcher) {
        const response = await fetcher(chatUrl, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(timeoutMs),
          headers: {
            'content-type': 'application/json',
            'user-agent': 'IO-Screening/0.1',
          },
          body: bodyStr,
        });
        status = response.status;
        raw = await response.text();
        if (Buffer.byteLength(raw, 'utf8') > maxBytes) {
          throw new Error('agent response exceeded maximum allowed size');
        }
      } else {
        const out = await postJsonWithSafeLookup(urlObj, bodyStr, {
          timeoutMs,
          maxBytes,
          safeLookup,
        });
        status = out.status;
        raw = out.raw;
      }

      const latencyMs = Math.round(performance.now() - started);
      if (status < 200 || status >= 300) {
        return {
          ok: false,
          status,
          latencyMs,
          text: '',
          error: `agent endpoint returned HTTP ${status}`,
        };
      }
      let parsed = null;
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = null;
      }
      const text = extractReplyText(parsed, raw).trim();
      return { ok: true, status, latencyMs, text, error: null };
    } catch (err) {
      const latencyMs = Math.round(performance.now() - started);
      const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
      return {
        ok: false,
        status: 0,
        latencyMs,
        text: '',
        error: isTimeout ? `probe timed out after ${timeoutMs}ms` : 'agent endpoint unreachable',
      };
    }
  };
}
