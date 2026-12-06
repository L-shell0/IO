#!/usr/bin/env node
// Agent side: a small stdio MCP server. It holds one client token and nothing else; it cannot
// approve payments, read keys or reach the chain. Standard library only.
//
//   HUB_TOKEN_FILE  file with the client token (or HUB_TOKEN)
//   HUB_PORT        local port on 127.0.0.1 that reaches the signer, e.g. an SSH forward (default 8787)
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const text = (description) => ({ type: 'string', description });

export const TOOLS = [
  { name: 'balance', description: 'Balance, limits and amount used today for your wallet (Concordium testnet). Amounts are integer base units; both CCD and EUDemo have 6 decimals.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'request_payment', description: 'Ask the signer to pay. It applies fixed rules and may refuse, or hold the payment for a human to approve. You cannot approve it yourself.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['asset', 'amount', 'payee', 'reason', 'idempotency_key'],
      properties: {
        asset: { type: 'string', enum: ['CCD', 'EUDemo'] },
        amount: text('Integer base units as a string. 1.5 CCD is "1500000".'),
        payee: text('Recipient account address; must be on the allow list.'),
        reason: text('Why, in one line (max 280 characters). The human reads this.'),
        idempotency_key: text('Unique per intended payment (8-128 chars). Reuse it when retrying the same payment.'),
      } } },
  { name: 'payment_status', description: 'Current status of one of your payments.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['payment_id'], properties: { payment_id: text('The paymentId returned by request_payment.') } } },
];

export function hubClient({ port, token, fetcher = fetch }) {
  const call = async (path, body) => {
    const response = await fetcher(`http://127.0.0.1:${port}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${token}`, ...(body && { 'content-type': 'application/json' }) },
      body: body && JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(60_000),
    });
    return { ok: response.ok, body: await response.json() };
  };
  return {
    balance: () => call('/v1/balance'),
    request_payment: ({ asset, amount, payee, reason, idempotency_key: idempotencyKey }) =>
      call('/v1/payments', { asset, amount, payee, reason, idempotencyKey }),
    payment_status: ({ payment_id: id }) => {
      if (!/^[0-9a-f-]{36}$/.test(id ?? '')) return { ok: false, body: { error: 'invalid payment_id' } };
      return call(`/v1/payments/${id}`);
    },
  };
}

export async function handle(message, hub) {
  const { id, method, params } = message ?? {};
  if (id === undefined || id === null) return null; // notification
  const result = (value) => ({ jsonrpc: '2.0', id, result: value });
  const failure = (code, reason) => ({ jsonrpc: '2.0', id, error: { code, message: reason } });
  if (method === 'initialize') {
    const asked = params?.protocolVersion;
    return result({ protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0], capabilities: { tools: {} }, serverInfo: { name: 'payment-hub', version: '0.1.0' } });
  }
  if (method === 'ping') return result({});
  if (method === 'tools/list') return result({ tools: TOOLS });
  if (method !== 'tools/call') return failure(-32601, 'method not found');
  if (!TOOLS.some((tool) => tool.name === params?.name)) return failure(-32602, 'unknown tool');
  let answer;
  try {
    answer = await hub[params.name](params.arguments ?? {});
  } catch {
    answer = { ok: false, body: { error: 'the signer is not reachable; if a payment was being requested, retry with the same idempotency_key' } };
  }
  return result({ content: [{ type: 'text', text: JSON.stringify(answer.body) }], isError: !answer.ok });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const token = process.env.HUB_TOKEN_FILE ? readFileSync(process.env.HUB_TOKEN_FILE, 'utf8').trim() : process.env.HUB_TOKEN;
  if (!token) {
    console.error('set HUB_TOKEN_FILE or HUB_TOKEN');
    process.exit(1);
  }
  const port = Number(process.env.HUB_PORT ?? 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error('HUB_PORT is invalid');
    process.exit(1);
  }
  const hub = hubClient({ port, token });
  createInterface({ input: process.stdin }).on('line', async (line) => {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } })}\n`);
    }
    const reply = await handle(message, hub);
    if (reply) process.stdout.write(`${JSON.stringify(reply)}\n`);
  });
}
