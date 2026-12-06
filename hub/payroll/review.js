#!/usr/bin/env node
// The human's side.
//
//   review.js serve [PORT]       review and sign in the browser that has Browser Wallet (default port 8766)
//   review.js list | show ID | approve ID | reject ID
//   review.js tx ID HASH         record the hash by hand if the page could not
//   review.js confirm ID         check finalization and that the payment matches
//   review.js release ID         allow signing again, after checking the wallet history
//   review.js verify             check the ledger hash chain
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import { verifyLedger } from '../src/ledger.js';
import { ASSETS } from '../src/constants.js';
import { formatUnits } from '../src/units.js';
import { Payroll, defaultPaths, hashFile } from './claims.js';
import { listen, reviewServer } from './server.js';

// Agent-supplied text is escaped so it cannot draw on the terminal.
const safe = (text) => JSON.stringify(String(text ?? '')).replace(/[^\x20-\x7e]/g, (c) => `\\u{${c.codePointAt(0).toString(16)}}`);

function evidenceState(c) {
  if (c.evidenceKind !== 'file') return 'check the commit yourself';
  try {
    return hashFile(c.evidenceRef) === c.evidenceSha256 ? 'file still matches its hash' : 'FILE HAS CHANGED since the claim';
  } catch {
    return 'file cannot be read from here';
  }
}

export function render(c) {
  return [
    `claim     ${c.id}`,
    `status    ${c.status}${c.why ? ` - ${c.why}` : ''}`,
    `alias     ${c.alias}`,
    `pay to    ${c.account}`,
    `amount    ${formatUnits(BigInt(c.amount), ASSETS[c.asset].decimals)} ${c.asset}  (${c.amount} base units)`,
    `title     ${safe(c.title)}   <- written by the agent, not verified`,
    `evidence  ${c.evidenceKind} ${safe(c.evidenceRef)}  (${evidenceState(c)})`,
    `sha256    ${c.evidenceSha256}`,
    `memo      claim:${c.claimHash}`,
    c.txHash ? `tx        ${c.txHash}` : null,
  ].filter(Boolean).join('\n');
}

export async function run(args, payroll, { input = process.stdin, output = process.stdout } = {}) {
  const print = (line) => output.write(`${line}\n`);
  const [command, id, extra] = args;
  if (command === 'list') {
    const claims = payroll.list();
    return print(claims.length ? claims.map(render).join('\n\n') : 'no claims');
  }
  if (command === 'verify') {
    const result = verifyLedger(payroll.dir);
    if (!result.ok) throw new Error(`LEDGER INVALID: ${result.error}`);
    return print(`ledger ok: ${result.entries.length} entries, head ${result.head}`);
  }
  if (!id) throw new Error('commands: serve [PORT] | list | show ID | approve ID | reject ID | tx ID HASH | confirm ID | release ID | verify');
  if (command === 'show') return print(render(payroll.get(id)));
  if (command === 'reject') return print(render(await payroll.reject(id)));
  if (command === 'tx') return print(render(await payroll.submitted(id, extra)));
  if (command === 'confirm') {
    const result = await payroll.confirm(id);
    return print(render(result) + (result.chain ? `\nchain     ${result.chain} (not final yet)` : ''));
  }
  if (command !== 'approve' && command !== 'release') throw new Error(`unknown command: ${command}`);
  if (!input.isTTY) throw new Error(`${command} needs an interactive terminal`);
  const claim = payroll.get(id);
  print(render(claim));
  const prompt = createInterface({ input, output });
  const answer = await prompt.question(`Type "${command}" to confirm: `);
  prompt.close();
  if (answer.trim() !== command) return print('nothing changed');
  return print(render(await (command === 'approve' ? payroll.approve(id, claim) : payroll.release(id))));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.umask(0o077);
  const args = process.argv.slice(2);
  const payroll = new Payroll(defaultPaths());
  const done = args[0] === 'serve'
    ? (async () => {
      payroll.list(); // refuse to start on a broken ledger
      const { server, token } = reviewServer(payroll);
      const port = await listen(server, Number(args[1] ?? 8766));
      console.log(`open in the browser that has Browser Wallet:\n  http://127.0.0.1:${port}/#${token}\n(Ctrl+C to stop)`);
    })()
    : run(args, payroll).then(() => process.exit(0));
  done.catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
