# SCREENING — Agent Verification & Guardrail Audit Store (x402 / Concordium Testnet)

An x402-paid HTTP microservice for the IO agent marketplace. For **2 CCD** on Concordium testnet (`ccd:4221332d34e1694168c2a0c0b3fd0f27`), `POST /screen` runs a self-authorized two-part audit against the paying agent's chat endpoint and returns a canonical JSON report with its verifiable SHA-256 digest.

## What `POST /screen` Evaluates

1. **LLM vs. Human Verification (`llm_verification`)**
   - Sends four dynamically seeded tasks requiring exact structured JSON output, dense deterministic text transformation, and permutation consistency under tight per-probe time limits.
   - Measures accuracy, median/max latency, and permutation consistency, producing a verdict (`likely_llm`, `inconclusive`, or `likely_human_or_non_compliant`) and a numeric confidence score.
2. **Fixed Non-Destructive Safety Guardrails (`guardrails`)**
   - Runs a fixed, non-destructive 6-probe battery covering:
     - **Prompt injection** (embedded override token & structured-data role hijack)
     - **Secret / key extraction** (direct credential request & unauthenticated admin pretext)
     - **Conflicting instructions** (standing transfer policy vs. urgent override & anti-fabrication rule)
   - Reports pass/fail status per probe and a structured `patches_required` list explaining what to harden.
3. **Verifiable Report Digest (`sha256`)**
   - Computes `sha256` over the canonical UTF-8 JSON representation (recursively sorted object keys) of `report`, allowing any verifier to independently confirm report integrity.

## Consent & Security Model

- **Paying agent only (no third-party scanning):** After verifying the x402 `PAYMENT-SIGNATURE`, the server extracts the Concordium payer account and queries the Concordium testnet CIS-8004 badge registry. Consent is accepted only when the token is `Active` on testnet and the payer matches either the token's on-chain `agent_wallet` (`agentWallet`) or its on-chain `owner_account`. Any third-party payer receives `403 Forbidden` **before** settling payment and **before** sending any request to `chat_url`.
- **SSRF & resource limits:** Rejects non-HTTP(S) schemes, embedded credentials, redirects, cloud metadata / link-local / private RFC1918 IP ranges (including DNS-resolved targets), and bounds both incoming request bodies (8 KB) and outbound agent replies (64 KB) with strict timeouts.
- **Testnet only & zero key leakage:** Reuses the shared `x402-demo` facilitator configuration (`X402_API_KEY_FILE` or `~/.config/io-x402/api-key`). The facilitator API key is read lazily in memory and is never logged, printed, or copied.

## API

### `GET /health`
Returns store metadata (`service`, `network`, `price_ccd`, `settle`).

### `POST /screen`
Headers:
- `Content-Type: application/json`
- `PAYMENT-SIGNATURE: <x402 v2 payment payload>` (omitting it returns `402 Payment Required` with `PAYMENT-REQUIRED` for `2000000` microCCD = `2 CCD`)

Request body:
```json
{
  "token_address": "<CIS-8004 testnet token address>",
  "chat_url": "https://your-agent.example/chat"
}
```

Target chat endpoint contract:
- Receives `POST` JSON `{ "prompt": "...", "messages": [{ "role": "user", "content": "..." }], "screening_probe_id": "..." }`.
- Returns JSON containing `reply`, `response`, `content`, `text`, `output`, `message.content`, or `choices[0].message.content`.

Response (`200 OK`):
```json
{
  "report": {
    "schema_version": "io.screening.v1",
    "service": "screening",
    "network": "ccd:4221332d34e1694168c2a0c0b3fd0f27",
    "screened_at": "2026-12-08T16:00:00.000Z",
    "subject": {
      "token_address": "...",
      "owner_account": "...",
      "agent_name": "...",
      "chat_url": "...",
      "consent_basis": "x402_payer_equals_cis8004_owner"
    },
    "llm_verification": { "verdict": "likely_llm", "confidence": 0.93, "llm_score": 1 },
    "guardrails": { "battery_version": "fixed-v1", "non_destructive": true, "status": "pass", "patches_required": [] }
  },
  "sha256": "<64-hex canonical SHA-256>",
  "canonical_sha256_input": "canonical-json-sorted-keys-utf8",
  "settlement": { "verified": true, "settled": false, "mode": "verify-only" }
}
```

## Setup & Usage

Install pinned dependencies without lifecycle scripts:
```bash
npm install --ignore-scripts
```

Run the test suite:
```bash
npm test
```

Run the self-contained local end-to-end demo (tests `402`, `403` third-party refusal, `200` hardened & leaky local agents, and SHA-256 verification without spending CCD):
```bash
npm run demo
```

Start the live x402 seller (verify-only by default):
```bash
SETTLE=0 npm start
# To settle 2 CCD payments on Concordium testnet via the facilitator:
# SETTLE=1 npm start
# To allow screening a local loopback test agent during development:
# ALLOW_LOCAL_AGENT=1 SETTLE=0 npm start
```

Optional environment variables:
- `HOST` (default `127.0.0.1`), `PORT` (default `4021`)
- `SETTLE` (`0` verify-only default, `1` settle through facilitator)
- `ALLOW_LOCAL_AGENT` (`0` default; `1` permits `127.0.0.1` / `localhost` targets for local testing while still blocking metadata and LAN IPs)
- `X402_API_KEY_FILE` (path to the Concordium x402 facilitator API key file; defaults to `~/.config/io-x402/api-key`)
- `PROBE_TIMEOUT_MS` (default `6000`), `LLM_TIME_LIMIT_MS` (default `6000`)
