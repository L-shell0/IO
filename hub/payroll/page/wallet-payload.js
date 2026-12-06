// Turns a payment job into the arguments of window.concordium.sendTransaction, in the shapes the
// Browser Wallet 2.12.2 page script reads (extends the approach of the repository's signer page):
//   TransferWithMemo (22): amount.microCcdAmount (bigint), toAddress.decodedAddress (32 bytes), memo.data (bytes)
//   TokenUpdate (27): passed through to the wallet's SDK, which calls tokenId.toJSON() and operations.toJSON()
(function (root) {
  const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  function accountBytes(text) {
    let n = 0n;
    for (const c of text) {
      const k = B58.indexOf(c);
      if (k < 0) throw new Error('invalid base58');
      n = n * 58n + BigInt(k);
    }
    const hex = n.toString(16).padStart(74, '0');
    const raw = hexBytes(hex);
    if (raw.length !== 37 || raw[0] !== 1) throw new Error('not an account address');
    return raw.slice(1, 33); // the checksum was verified by the server's SDK
  }
  function hexBytes(hex) {
    if (typeof hex !== 'string' || hex.length % 2 || !/^[0-9a-f]*$/.test(hex)) throw new Error('invalid hex');
    return Uint8Array.from(hex.match(/../g) || [], (pair) => parseInt(pair, 16));
  }
  function walletArgs(job) {
    if (job.type === 22) {
      return [job.sender, 22, {
        amount: { microCcdAmount: BigInt(job.amount) },
        toAddress: { address: job.recipient, decodedAddress: accountBytes(job.recipient) },
        memo: { data: hexBytes(job.memoHex) },
      }];
    }
    if (job.type === 27) {
      hexBytes(job.operationsHex);
      return [job.sender, 27, { tokenId: { toJSON: () => job.tokenId }, operations: { toJSON: () => job.operationsHex } }];
    }
    throw new Error('unsupported transaction type');
  }
  const api = { walletArgs, accountBytes, hexBytes };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.WalletPayload = api;
})(typeof window !== 'undefined' ? window : globalThis);
