# IO live feed

Follows finalized blocks on Concordium testnet and records payments to the Lilith's Library pay-to account (agents pay 10 CCD each via x402 with sponsored transactions). After every poll it writes a static JSON file, so the public website only ever reads a file served by nginx and never calls a private backend.

Each finalized block is read in order over gRPC (`getConsensusStatus`, `getBlocksAtHeight`, `getBlockInfo`, `getBlockTransactionEvents`). Account transfers whose receiver is `LIVE_PAY_TO` are stored in SQLite (unique tx hash, so no duplicates). The last processed height is persisted, so a restart resumes without gaps. Transient gRPC errors are logged and retried with backoff.

## Environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `LIVE_PAY_TO` | `4LkGNzs5BJpFGT9prLsvN4F2bWFLdhExwfiwJNj74gFvNFEq31` | Receiving account to watch |
| `LIVE_START_HEIGHT` | required on first run | Block height to start from, or `latest`. Ignored once the DB has a height |
| `LIVE_DB` | required | SQLite file path |
| `LIVE_OUT` | required | Output JSON path (written atomically) |
| `LIVE_INTERVAL_MS` | `4000` | Poll interval |
| `LIVE_GRPC_HOST` / `LIVE_GRPC_PORT` | `grpc.testnet.concordium.com` / `20000` | Node to follow |

## Run locally

```sh
cd hub && npm ci --ignore-scripts
LIVE_START_HEIGHT=latest LIVE_DB=/tmp/live.sqlite LIVE_OUT=/tmp/live-library.json node live-feed/index.js
node --test live-feed/*.test.js
```

Output: `{updatedAt, payTo, network, lastHeight, count, totalCcd, items[<=50 newest first]}`, each item `{hash, height, time, from, name, ccd, explorer}`.

## Deployment (Linux)

Needs Node 22+ (24+ recommended for `node:sqlite`), outbound gRPC to `grpc.testnet.concordium.com:20000`, and no inbound port. Point `LIVE_OUT` at `<web root>/IO/data/live-library.json` and let nginx serve it as a plain static file. Use a `LIVE_DB` outside the web root.

`/etc/systemd/system/io-live-feed.service`:

```ini
[Unit]
Description=IO live feed (Concordium testnet payments to static JSON)
After=network-online.target
Wants=network-online.target

[Service]
User=iofeed
WorkingDirectory=/opt/io/hub
Environment=LIVE_START_HEIGHT=latest
Environment=LIVE_DB=/var/lib/io-live/live.sqlite
Environment=LIVE_OUT=/var/www/lempyra.com/IO/data/live-library.json
ExecStart=/usr/bin/node live-feed/index.js
Restart=always
RestartSec=5
StateDirectory=io-live

[Install]
WantedBy=multi-user.target
```

The `iofeed` user needs write access to the `IO/data` directory. With pm2 instead: `pm2 start live-feed/index.js --name io-live-feed` with the same environment variables.
