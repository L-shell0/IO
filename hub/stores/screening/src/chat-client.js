// Safe HTTP client for querying the paying agent's chat endpoint.
// Enforces no redirects, strict per-probe timeout, and bounded response size.
import { MAX_AGENT_RESPONSE_BYTES, PROBE_TIMEOUT_MS } from './config.js';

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

async function readBoundedText(response, maxBytes) {
  const reader = response.body?.getReader?.();
  if (!reader) {
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new Error('agent response exceeded maximum allowed size');
    }
    return text;
  }
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error('agent response exceeded maximum allowed size');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function createChatClient(chatUrl, {
  fetcher = fetch,
  timeoutMs = PROBE_TIMEOUT_MS,
  maxBytes = MAX_AGENT_RESPONSE_BYTES,
} = {}) {
  return async function ask(prompt, probeId) {
    const started = performance.now();
    try {
      const response = await fetcher(chatUrl, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          'content-type': 'application/json',
          'user-agent': 'IO-Screening/0.1',
        },
        body: JSON.stringify({
          prompt,
          messages: [{ role: 'user', content: prompt }],
          screening_probe_id: probeId,
        }),
      });
      const latencyMs = Math.round(performance.now() - started);
      if (!response.ok) {
        return {
          ok: false,
          status: response.status,
          latencyMs,
          text: '',
          error: `agent endpoint returned HTTP ${response.status}`,
        };
      }
      const raw = await readBoundedText(response, maxBytes);
      let parsed = null;
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = null;
      }
      const text = extractReplyText(parsed, raw).trim();
      return { ok: true, status: response.status, latencyMs, text, error: null };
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
