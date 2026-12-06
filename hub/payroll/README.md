# payroll: agents get paid for completed tasks (testnet)

An agent files a **claim**, a human reviews it, and the human **signs the payment in Concordium Browser Wallet** from the
treasury account. Receiving needs no agent keys and no server; there are no keys anywhere in this directory.

    claim.js (agent) -> ledger -> review.js (human) -> page on 127.0.0.1 -> Browser Wallet -> testnet -> confirm -> ledger

It uses the SDK installed in the parent directory (`cd .. && npm ci --ignore-scripts`).

## Setup

    cd hub/payroll
    cp registry.example.json registry.json      # gitignored; fill in treasury, agent accounts, badge tokens, caps

Each alias maps to one account and its badge token address. Caps are integer base units (6 decimals for both assets),
per claim and per alias per UTC day.

**EUDemo has an allow list.** The treasury and every receiving account must be on it (and the treasury must hold
EUDemo), or the chain rejects the transfer. The signing wallet also needs CCD for the fee.

## Use

Agent:

    node claim.js file --alias agent-a --title "what was done" --evidence PATH --asset EUDemo --amount 1000000
    node claim.js file --alias agent-a --title "what was done" --commit FULL_COMMIT_HASH --asset EUDemo --amount 1000000
    node claim.js status CLAIM_ID

Human:

    node review.js serve          # prints http://127.0.0.1:8766/#TOKEN ; open it in the browser with the wallet
    node review.js list | show ID | approve ID | reject ID
    node review.js confirm ID     # after signing (or use the button)
    node review.js verify

On the page: **approve**, then **sign in wallet**. Compare recipient and amount **in the wallet window**, with the
treasury account selected and the wallet on testnet. Then **check finalization**.

## Rules

- A claim is refused unless the official badge check (`agent-registry-mcp.concordium.com`, testnet) passes **and** the
  badge is owned by the registered account. A different account stated with `--account` is refused. The badge and the
  registry are checked again at approval and before signing.
- Caps count claims filed that day which are not refused or rejected.
- The same evidence (SHA-256 of the file's bytes, or of the full commit hash) cannot be claimed twice, by anyone. A
  refused or rejected claim frees it.
- `claimHash` is the SHA-256 of the claim (id, alias, account, title, evidence kind and hash, asset, amount, time). The
  payment memo is the CBOR text `claim:<claimHash>`.
- EUDemo is paid as a protocol-level token transfer with memo. A claim filed in CCD is paid as a CCD transfer with
  memo; that is the fallback if the wallet cannot send the token. Amounts are never converted.
- `paid` is recorded only for a finalized, successful testnet transaction that is exactly one transfer, from the
  treasury, to the claim's account, in the claimed asset and amount, with that memo.

| Status | Meaning |
|---|---|
| `pending`, `refused`, `rejected` | awaiting the human; failed a rule; turned down |
| `approved` | may be signed (also after a transaction the chain rejected) |
| `signing` | handed to the wallet; locked so it cannot be sent twice |
| `submitted`, `paid` | hash recorded; finalized and matching |
| `mismatch` | finalized but not what was claimed; needs a human |

If the wallet reports an error, or the page closes while signing, the claim stays `signing`. Look at the wallet history:
if the payment went out, enter its hash (button, or `review.js tx ID HASH`); only if it did not, use `release`.

## Tests

    cd hub
    node --test payroll/test/*.test.js

Badge check and node are mocks. One test rebuilds the payload from the page's wallet arguments with the SDK.

## How the wallet call was checked, and what was not

The shapes passed to `window.concordium.sendTransaction` follow the types of
`@concordium/browser-wallet-api-helpers` 3.3.0 (which has a `TokenUpdate` overload) and a reading of the page script of
Browser Wallet 2.12.2. **No real wallet has signed anything from this code.** Still to confirm by hand on testnet:

- the wallet accepts the token update arguments (type 27) and shows recipient, amount and memo correctly;
- the same for CCD with memo (type 22);
- a plain token transfer from the wallet produces exactly one chain event, so that `confirm` reports `paid`
  (if it produces more, the claim shows `mismatch`, never a false `paid`);
- the page can reach `window.concordium` on this address.

## Honest limits

- The chain enforces none of the claim rules. The only thing that moves money is the human's signature: **the wallet
  window is the check that counts.**
- Anything running as the same user as the reviewer can edit the registry, the code, the page or the ledger, imitate a
  terminal, or read the page token. The hash chain shows partial edits, not a complete rewrite.
- Evidence hashes stop exact repeats only; one changed byte is new evidence. Whether the work is real and worth the
  amount is the human's judgement. A commit hash is not looked up anywhere.
- The claim's alias is not authenticated: anyone who can run `claim.js` can file for any alias. The money can only go
  to that alias's registered account.
- The ledger keeps evidence paths as typed; `data/` and `registry.json` are gitignored.
- No automatic expiry of claims, and no rate limit on refused ones.
- If a process is killed while holding the ledger lock, remove `data/lock` by hand.
