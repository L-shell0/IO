#!/usr/bin/env node
// The signer daemon. Run it as the signer user. Usage: daemon.js [--data DIR]
import { pathToFileURL } from 'node:url';
import { badgeChecker } from './badge.js';
import { nodeChain } from './chain.js';
import { DEFAULT_DATA_DIR } from './constants.js';
import { Engine } from './engine.js';
import { adminServer, httpServer, listenHttp, takeLock } from './server.js';
import { checkDataDir, loadConfig, loadPolicy, walletForToken } from './settings.js';
import { loadWallet } from './wallets.js';

export async function startDaemon({ dir, chain, badge = badgeChecker(), log = console.log, now }) {
  process.umask(0o077);
  checkDataDir(dir);
  const config = loadConfig(dir);
  const policy = loadPolicy(dir);
  walletForToken(dir, 'x'.repeat(32)); // fails now if clients.json is unusable
  for (const alias of policy.wallets.keys()) {
    try {
      loadWallet(dir, alias);
    } catch (error) {
      // A missing export only disables that wallet; loose permissions stop the daemon.
      if (!error.message.endsWith('no export file')) throw error;
      log(error.message);
    }
  }
  const node = chain ?? nodeChain(config.node);
  await node.assertTestnet();
  const release = takeLock(dir);
  let engine;
  let api;
  let admin;
  try {
    engine = new Engine({ dir, config, chain: node, badge, log, now });
    api = httpServer(engine, log);
    const port = await listenHttp(api, config.listenPort);
    admin = await adminServer(engine);
    const timer = setInterval(() => engine.reconcile().catch((error) => log(`status check failed: ${error.message}`)), 5000);
    log(`signer listening on 127.0.0.1:${port} (testnet, ${config.dryRun ? 'DRY RUN' : 'LIVE'})`);
    return {
      engine,
      port,
      async stop() {
        clearInterval(timer);
        api.closeAllConnections();
        await new Promise((done) => api.close(done));
        await new Promise((done) => admin.close(done));
        await engine.close();
        release();
      },
    };
  } catch (error) {
    api?.close();
    admin?.close();
    release();
    throw error;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const flag = process.argv.indexOf('--data');
  const dir = flag > 0 ? process.argv[flag + 1] : process.env.HUB_DATA ?? DEFAULT_DATA_DIR;
  try {
    const daemon = await startDaemon({ dir, log: (line) => console.log(`${new Date().toISOString()} ${line}`) });
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => daemon.stop().then(() => process.exit(0)));
  } catch (error) {
    console.error(`refusing to start: ${error.message}`);
    process.exit(1);
  }
}
