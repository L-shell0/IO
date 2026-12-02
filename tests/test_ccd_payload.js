// node tests/test_ccd_payload.js  -> prueba el convertidor de payload para Browser Wallet (sin dependencias)
const assert = require("assert"); const { b58, rev } = require("../signer/ccd_payload.js");
const K = "3viXtQEuj9Q5QNRvvWDQ3vBUPZYnk5Z7eAZxxZPrcgyJwX8fWY", L = "4LkGNzs5BJpFGT9prLsvN4F2bWFLdhExwfiwJNj74gFvNFEq31";
for (const a of [K, L]) { const r = b58(a); assert.strictEqual(r.length, 37); assert.strictEqual(r[0], 1); }
const p = rev({ amount: { microCcdAmount: { __bigint: "1000000" } }, toAddress: { __address: K } });
assert.strictEqual(typeof p.amount.microCcdAmount, "bigint"); assert.strictEqual(p.amount.microCcdAmount, 1000000n);
assert.strictEqual(p.toAddress.decodedAddress.length, 32); assert.strictEqual(p.toAddress.address, K);
assert.throws(() => b58("0OIl"), /base58/);                              // caracteres fuera del alfabeto
assert.throws(() => rev({ __address: "1111" }), /32 bytes/);           // no es una cuenta
assert.deepStrictEqual(rev({ a: 1, b: "x", c: null }), { a: 1, b: "x", c: null });
console.log("ccd_payload: ok");
