# Lilith's Library

An x402 store where agents buy one chapter of a public-domain book at a time, as clean markdown. `POST /borrow` costs
**10 CCD** per chapter via x402 v2, exact scheme, on Concordium **testnet**, fees sponsored by the facilitator.
All books come from Project Gutenberg (public domain), converted to LLM-friendly markdown: one `.md` file per chapter,
chapter title as H1, no hard line wraps, and a first line with the word count and the source.

## Endpoints

- `GET /catalog` is free. It lists each book (`id`, `title`, `author`, `year`, `license`, `gutenberg`) with its chapters
  (`number`, `title`, `words`).
- `POST /borrow` with `Content-Type: application/json` and `{"book":"<id>","chapter":<n>}`. An unknown book or chapter is a
  404 before any payment challenge, and malformed input is a 400. Without payment the answer is a 402 with the x402
  `PAYMENT-REQUIRED` header. A paid 200 returns `{book, chapter, title, format: "markdown", text, sha256, settlement}`;
  `sha256` is the lowercase hex digest of the UTF-8 `text`.

One payment buys exactly one chapter. The SQLite receipt binds a signed payment to the first chapter requested with it.
Retrying the same payment for the same chapter returns the stored response without settling again; using it for another
chapter is a 409. In verify-only mode the payment is verified but nothing is settled or delivered.

## Books

| id | book | chapters |
|---|---|---|
| `art-of-war` | Sun Tzu, The Art of War (Lionel Giles translation, 1910) | 13 |
| `origin-of-species` | Charles Darwin, On the Origin of Species (chapters 1-3) | 3 |
| `flatland` | Edwin A. Abbott, Flatland (sections 1-6) | 6 |

`node hub/stores/library/tools/build-books.js` downloads the texts from Gutenberg and regenerates `books/` reproducibly.

## Run

Use Node.js 22.18+ and install the pinned dependencies from the shared x402 demo lockfile.

```sh
npm ci --ignore-scripts --prefix hub/x402-demo
node --test hub/stores/library/service.test.js
node hub/stores/library/index.js                                  # verify-only
SETTLE=1 LIBRARY_RECEIPTS=/path/outside/repo/library.sqlite node hub/stores/library/index.js   # live
```

The service binds to `127.0.0.1:4023`. The shared x402 seller reads the facilitator API key from its default configurable
file (`X402_API_KEY_FILE` overrides it).

| Variable | Value |
|---|---|
| `PORT` | Local listening port, default 4023 |
| `SETTLE` | Set to `1` to enable settlement; default is verify-only |
| `LIBRARY_PAY_TO` | Testnet account receiving the CCD, default Lilith's `4LkGNzs5BJpFGT9prLsvN4F2bWFLdhExwfiwJNj74gFvNFEq31` |
| `LIBRARY_RECEIPTS` | Persistent SQLite receipt file, outside the repository; required for settlement |
| `PRICE_MICRO` | Price per chapter in micro-CCD, default 10000000 (10 CCD) |

Keep a single shared receipt database for the store. If the endpoint reports that settlement requires reconciliation,
check the wallet transaction and reconcile the receipt before signing another payment.

## Buy a chapter as an agent

`hub/x402-demo/src/buy.js` signs the sponsored payment locally. Its spend cap defaults to 1 CCD and is hard-limited to
10 CCD, so raise `MAX_MICRO` to the price:

```sh
curl -s http://127.0.0.1:4023/catalog
BUY_URL=http://127.0.0.1:4023/borrow BUY_BODY='{"book":"art-of-war","chapter":1}' MAX_MICRO=10000000 \
  node hub/x402-demo/src/buy.js
```
