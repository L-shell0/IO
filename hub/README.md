# hub: a payment signer for AI agents (Concordium testnet)

AI agents **request** payments. A signer service on a separate server holds each agent account's key, applies fixed
rules and signs only what the rules allow. Larger payments wait until a human approves them.

    workstation (agents)                          Ubuntu server
    agent -> src/mcp.js -> 127.0.0.1:8787 ==SSH forward==> 127.0.0.1:8787  signer daemon (user iosigner)
             (client token only)        (restricted user)                  keys, policy, ledger (mode 700)
    human ---------------- own admin SSH login ----------------> hub-admin approve ID

Testnet only: the daemon checks the node's genesis hash (`ccd:4221332d34e1694168c2a0c0b3fd0f27`) at start and before
signing, and accepts only wallet exports marked `testnet`. Assets: CCD and the protocol-level token EUDemo.

| Path | What |
|---|---|
| `src/daemon.js`, `engine.js`, `server.js` | signer, state machine, HTTP API and admin socket |
| `src/admin.js` | operator CLI (approve, reject, kill, verify, client tokens) |
| `src/mcp.js` | stdio MCP server: `balance`, `request_payment`, `payment_status` |
| `install.sh`, `deploy/` | server install, systemd unit, SSH restrictions |
| `examples/` | config (dry run), policy (wallet disabled), empty client list |

## Tests (no network, no real keys)

    cd hub
    npm ci --ignore-scripts
    npm test

Keys are generated on the spot and the node is a mock. Signatures are verified against the throwaway public keys.

## Setup (human)

Placeholders: `ADMIN_USER`, `SERVER`, `ACCOUNT.export`, `PAYMENT_ID`. Use a testnet account made only for this.

**0. Before you start.** The server should run nothing you do not trust. Your admin login must not be usable by the
agents: protect its key with a passphrase or hardware key, do not leave it loaded in an agent that other processes can
use, and do not reuse SSH connections (`ControlMaster`). `sudo` on the server must ask for a password: many cloud images
ship a `NOPASSWD` rule for the default user (see `sudo -l` and `/etc/sudoers.d/`).

**1. Copy the code and Node to the server.** Review the checkout first (`git status`, `git diff`): this is the code
that will hold the keys.

    rsync -a --exclude node_modules ./hub/ ADMIN_USER@SERVER:hub/        # on the workstation
    # on the server: download node-vXX.Y.Z-linux-ARCH.tar.xz and SHASUMS256.txt from https://nodejs.org/dist/

**2. Install** (on the server; Node 22 or newer):

    cd ~/hub
    sudo ./install.sh ~/node-vXX.Y.Z-linux-ARCH.tar.xz SHA256_FROM_SHASUMS256

**3. Add the key.** Export a single account from the Browser Wallet while no agent is running, copy it over your admin
login, then delete both loose copies.

    scp ACCOUNT.export ADMIN_USER@SERVER:agent-a.export                   # workstation
    sudo install -o iosigner -g iosigner -m 600 ~/agent-a.export /var/lib/agent-payment-hub/keys/agent-a.export
    shred -u ~/agent-a.export                                             # then delete the workstation copy

**4. Write the policy.** Add payees, set limits, set `"enabled": true`.

    sudoedit -u iosigner /var/lib/agent-payment-hub/policy.json

**5. Create the client token** for that wallet (shown once; only its hash is stored):

    sudo -u iosigner /opt/agent-payment-hub/bin/hub-admin add-client agent-a

On the workstation put it in a file only you can read, for example `agent-a.token` (mode 600), outside the repository.

**6. Start the signer** (dry run until step 9):

    sudo systemctl enable --now agent-payment-hub
    journalctl -u agent-payment-hub -n 20

**7. Restricted tunnel user.** No new port is opened; this uses the existing SSH service.

    # workstation: a key used for nothing else
    ssh-keygen -t ed25519 -f ~/.ssh/agent_tunnel -C agent-tunnel

    # server
    sudo useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin agent-tunnel
    sudo install -d -o root -g root -m 755 /etc/ssh/authorized_keys
    sudoedit /etc/ssh/authorized_keys/agent-tunnel          # one line, see below
    sudo chmod 644 /etc/ssh/authorized_keys/agent-tunnel
    sudo install -o root -g root -m 644 ~/hub/deploy/sshd-agent-tunnel.conf /etc/ssh/sshd_config.d/60-agent-tunnel.conf
    sudo sshd -t && sudo systemctl reload ssh

The line (`deploy/authorized_keys.example`), with your public key:

    restrict,port-forwarding,permitopen="127.0.0.1:8787",command="/usr/sbin/nologin" ssh-ed25519 TUNNEL_PUBLIC_KEY_BASE64 agent-tunnel

`agent-tunnel` gets no sudo, no shell and no group memberships. If your `sshd_config` has `AllowUsers` or `AllowGroups`,
add it there. Keep your admin session open while reloading SSH.

**8. Connect from the workstation.**

    ssh -N -L 127.0.0.1:8787:127.0.0.1:8787 -i ~/.ssh/agent_tunnel -o IdentitiesOnly=yes \
        -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 agent-tunnel@SERVER

Check the restrictions: the same command without `-N` must not give a shell, and a forward to any other port
(for example `-L 127.0.0.1:2222:127.0.0.1:22`) must fail when used.

MCP client entry (paths are placeholders; one entry and one token per agent):

    { "mcpServers": { "payment-hub": {
        "command": "node", "args": ["/PATH/TO/hub/src/mcp.js"],
        "env": { "HUB_PORT": "8787", "HUB_TOKEN_FILE": "/PATH/TO/agent-a.token" } } } }

`mcp.js` uses only the Node standard library, so the workstation needs no `npm install` to run it.

**9. Go live (testnet).** After a dry run looks right, set `"dryRun": false`:

    sudoedit -u iosigner /var/lib/agent-payment-hub/config.json
    sudo systemctl restart agent-payment-hub

## Operating it

From the workstation, over your **own admin login** (never the tunnel user):

    ssh -t ADMIN_USER@SERVER sudo -k -u iosigner /opt/agent-payment-hub/bin/hub-admin list
    ssh -t ADMIN_USER@SERVER sudo -k -u iosigner /opt/agent-payment-hub/bin/hub-admin approve PAYMENT_ID

`approve` shows wallet, amount, payee, the agent's reason and whether the signer is live, then asks you to type
`approve`. Other commands: `list --all`, `show ID`, `reject ID`, `kill`, `resume`, `verify`, `add-client ALIAS`,
`revoke-client ALIAS`.

Policy, client list and kill switch are re-read on every request. `config.json` is read at start. A policy file that
does not parse, or has an unknown field, refuses everything.

## Rules

Amounts are strings of integer base units (CCD and EUDemo: 6 decimals, so `"1500000"` is 1.5).

    "agent-a": {
      "enabled": true,
      "expires": "2026-12-09T00:00:00Z",
      "assets": { "CCD": { "maxPerPayment": "10000000", "maxPerDay": "25000000", "approvalAbove": "2000000" } },
      "payees": [ { "address": "PAYEE_ACCOUNT_ADDRESS", "label": "shop", "badgeToken": "PAYEE_BADGE_TOKEN_ADDRESS" } ],
      "requirePayeeBadge": false,
      "requireSenderBadge": false,
      "senderBadgeToken": "SENDER_BADGE_TOKEN_ADDRESS"
    }

(`badgeToken` and `senderBadgeToken` are only needed when the matching rule is on; leave them out otherwise.)

- Default deny: unknown wallet, asset or payee, and malformed amounts, are refused.
- The daily limit is per wallet and asset, by UTC day. Pending approvals and payments with no final outcome count.
- Amounts above `approvalAbove` wait for approval (`"0"` means every payment). They expire after `approvalTtlMinutes`.
  All rules are checked again at approval.
- Badge rules call `agent-registry-mcp.concordium.com/v1/badge-check` and require a valid, active testnet badge whose
  owner is the account concerned. Any error refuses.
- An idempotency key repeats the earlier answer; with different content it is rejected. After `refused`, `error`,
  `rejected`, `expired` or `failed`, a new attempt needs a new key.

Statuses: `refused`, `pending_approval`, `rejected`, `expired`, `error` (nothing sent), `dry_run`, `submitted`,
`unknown` (submission unclear; never re-sent, stays reserved), `committed`, `finalized`, `failed` (rejected on chain).
`authorized` and `signed` are momentary.

**Dry run** builds and signs but never submits, and does not return or store the signed transaction. It still reads
from the node (genesis, nonce, token information), so the sender account must exist on testnet.

**Ledger**: `ledger.jsonl` records each request, decision, reason, transaction hash and status; each line includes the
hash of the previous one. The daemon refuses to start if the chain does not verify. `verify` prints the head hash; note
it somewhere off the server now and then.

## Threat model

Meant to hold against: an agent that is mistaken, manipulated by its input or hostile, with full control of the
workstation account it runs in, but with **no** admin access to the server.

| Attempt | Answer |
|---|---|
| read keys, change policy or code | they are on the server; the tunnel user can only open the signer port |
| approve its own payment | no such route in the HTTP API; approval uses a Unix socket in a mode 700 directory |
| exceed limits by racing or retrying | requests are processed one at a time; open payments are reserved; idempotency keys |
| pay someone else | payee allow list |
| mislead the operator through the reason text | control and formatting characters refused, display escaped; the text remains a claim |
| call from a web page | `Origin` refused, `Host` must be a loopback name, token required |
| edit history | hash chain and head file, as far as stated below |

## Honest limits

- **The chain does not enforce any of this.** The limits live in this off-chain service. The account key can still
  sign anything.
- **Anyone with admin SSH, root, `sudo`, or access to the cloud console or provider API of that server bypasses the
  limits**: they can read keys, edit policy, code and ledger, reset passwords or snapshot the disk. This includes the
  provider itself, and any cloud credentials or admin key lying where an agent on the workstation can use them.
- An agent running as your user on the workstation can tamper with your shell, terminal or `ssh` command and so
  capture the password you type when approving. For real separation approve from another device or account.
- The key also exists wherever it came from (Browser Wallet, seed phrase, any copy of the export). If an agent can
  reach one of those, the signer is beside the point.
- Tokens separate wallets only if agents cannot read each other's token files. Agents running as one user can.
- Any local process on the workstation or the server can reach the port; only the token protects it. While the tunnel
  is down, a local process could listen on the workstation port and collect a token sent to it. Revoke if in doubt.
- CCD fees are not counted in the limits.
- Daily limits use the server clock.
- The ledger shows accidental damage and partial edits. Whoever can write both files can rewrite it completely; only a
  head hash noted elsewhere reveals that. A half-written line after a crash also stops the daemon until a human looks.
- The node is trusted for balances, nonces and status. A Concordium transaction does not name its network, so keep
  these keys testnet-only.
- The badge check trusts the answer of the official service over HTTPS.
- No rate limit: an agent can fill the ledger with refused requests.
- `npm audit` reports a moderate advisory in `uuid`, a dependency of the pinned SDK.
- A proof of concept: not audited.
