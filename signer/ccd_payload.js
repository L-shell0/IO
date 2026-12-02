// Convierte un job.json en los argumentos que espera window.concordium.sendTransaction (Browser Wallet 2.12.x).
// Formato leido del codigo de la extension: amount.microCcdAmount (bigint) y toAddress.decodedAddress (32 bytes).
// Marcas en job.json: {"__bigint":"123"} -> BigInt, {"__address":"<base58>"} -> {address, decodedAddress}.
(function (root) {
  const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  function b58(t) {
    let n = 0n;
    for (const c of t) { const k = B58.indexOf(c); if (k < 0) throw new Error("base58 invalido"); n = n * 58n + BigInt(k); }
    let h = n.toString(16); if (h.length % 2) h = "0" + h;
    const b = []; for (let x = 0; x < h.length; x += 2) b.push(parseInt(h.slice(x, x + 2), 16));
    let z = 0; for (const c of t) { if (c === "1") z++; else break; }
    return new Uint8Array([...Array(z).fill(0), ...b]);
  }
  function rev(o) {
    if (o === null || typeof o !== "object") return o;
    if ("__address" in o) {
      const raw = b58(o.__address);
      if (raw.length !== 37 || raw[0] !== 1) throw new Error("direccion no es una cuenta base58check de 32 bytes");
      return { address: o.__address, decodedAddress: raw.slice(1, 33) };
    }
    if ("__bigint" in o) return BigInt(o.__bigint);
    return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, rev(v)]));
  }
  const api = { b58, rev };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.CcdPayload = api;
})(typeof window !== "undefined" ? window : globalThis);
