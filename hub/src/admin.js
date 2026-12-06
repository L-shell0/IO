#!/usr/bin/env node
// Operator commands. On the server, over your own admin login: sudo -u iosigner .../hub-admin list
//
//   list [--all]            payments that are open (or every payment)
//   show ID                 one payment
//   approve ID              show it, ask for confirmation, then sign and send
//   reject ID
//   kill | resume           kill switch on / remove the kill file
//   verify                  check the ledger hash chain
//   add-client ALIAS        new token for one wallet (printed once)
//   revoke-client ALIAS
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import { ASSETS, DEFAULT_DATA_DIR } from './constants.js';
import { verifyLedger } from './ledger.js';
import { adminCall } from './server.js';
import { addClient, checkDataDir, revokeClient } from './settings.js';
import { formatUnits } from './units.js';

// Agent-supplied text is escaped so it cannot draw on the operator's terminal.
const safe = (text) => JSON.stringify(String(text ?? '')).replace(/[^\x20-\x7e]/g, (c) => `\\u{${c.codePointAt(0).toString(16)}}`);

export function render(p) {
  const spec = Object.hasOwn(ASSETS, p.asset) ? ASSETS[p.asset] : undefined;
  const amount = spec && /^[0-9]+$/.test(p.amount) ? `${formatUnits(BigInt(p.amount), spec.decimals)} ${p.asset}  (${p.amount} base units)` : `${safe(p.amount)} ${safe(p.asset)}`;
  return [
    `payment  ${p.paymentId}`,
    `status   ${p.status}${p.why ? ` - ${p.why}` : ''}`,
    p.daemonMode ? `signer   ${p.daemonMode}` : null,
    `wallet   ${p.wallet}`,
    `amount   ${amount}`,
    `payee    ${safe(p.payee)}${p.payeeLabel ? `  [${p.payeeLabel}]` : ''}`,
    `reason   ${safe(p.reason)}   <- written by the agent, not verified`,
    `created  ${p.createdAt}`,
    p.txHash ? `tx       ${p.txHash}${p.dryRun ? '  (dry run, never submitted)' : ''}` : null,
  ].filter(Boolean).join('\n');
}

export async function run(args, { dir, input = process.stdin, output = process.stdout }) {
  const print = (line) => output.write(`${line}\n`);
  const [command, argument] = args;
  const needArgument = () => {
    if (!argument) throw new Error(`${command} needs an argument`);
  };
  checkDataDir(dir);
  if (command === 'verify') {
    const result = verifyLedger(dir);
    if (!result.ok) throw new Error(`LEDGER INVALID: ${result.error}`);
    print(`ledger ok: ${result.entries.length} entries, head ${result.head}`);
  } else if (command === 'add-client') {
    needArgument();
    print(addClient(dir, argument));
  } else if (command === 'revoke-client') {
    needArgument();
    print(`revoked ${revokeClient(dir, argument)} token(s)`);
  } else if (command === 'list') {
    const rows = await adminCall(dir, { command, all: argument === '--all' });
    print(rows.length ? rows.map(render).join('\n\n') : 'nothing to show');
  } else if (command === 'show' || command === 'reject') {
    needArgument();
    print(render(await adminCall(dir, { command: 'show', id: argument })));
    if (command === 'reject') print(`now: ${(await adminCall(dir, { command, id: argument })).status}`);
  } else if (command === 'approve') {
    needArgument();
    if (!input.isTTY) throw new Error('approval needs an interactive terminal');
    const p = await adminCall(dir, { command: 'show', id: argument });
    print(render(p));
    if (p.status !== 'pending_approval') throw new Error('this payment is not waiting for approval');
    const prompt = createInterface({ input, output });
    const answer = await prompt.question('Type "approve" to sign this payment, anything else to leave it pending: ');
    prompt.close();
    if (answer.trim() !== 'approve') return print('not approved');
    const expected = { wallet: p.wallet, asset: p.asset, amount: p.amount, payee: p.payee };
    print(render({ ...p, ...(await adminCall(dir, { command, id: argument, expected })) }));
  } else if (command === 'kill') {
    try {
      await adminCall(dir, { command });
    } catch {
      writeFileSync(join(dir, 'KILL'), '', { mode: 0o600 }); // works with the daemon down
    }
    print('kill switch ON');
  } else if (command === 'resume') {
    await adminCall(dir, { command });
    print('kill file removed (policy.killSwitch still applies)');
  } else {
    throw new Error('commands: list [--all] | show ID | approve ID | reject ID | kill | resume | verify | add-client ALIAS | revoke-client ALIAS');
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.umask(0o077);
  const args = process.argv.slice(2);
  let dir = process.env.HUB_DATA ?? DEFAULT_DATA_DIR;
  const flag = args.indexOf('--data');
  if (flag >= 0) [, dir] = args.splice(flag, 2);
  run(args, { dir }).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
