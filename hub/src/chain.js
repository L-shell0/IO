// Everything that talks to a Concordium node. Tests replace this object with a mock.
import { AccountAddress, TransactionHash, TransactionStatusEnum, isRejectTransaction } from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient, credentials } from '@concordium/web-sdk/nodejs';
import { TokenId } from '@concordium/web-sdk/plt';
import { ASSETS, TESTNET_GENESIS_PREFIX } from './constants.js';

export function assertTestnetGenesis(genesisHex) {
  if (typeof genesisHex !== 'string' || !genesisHex.toLowerCase().startsWith(TESTNET_GENESIS_PREFIX)) {
    throw new Error('the node is not on Concordium testnet; refusing');
  }
}

export function nodeChain({ host, port, tls }) {
  const client = new ConcordiumGRPCNodeClient(host, port, tls ? credentials.createSsl() : credentials.createInsecure(), { timeout: 15_000 });
  const consensus = () => client.getConsensusStatus();
  return {
    async assertTestnet() {
      assertTestnetGenesis(String((await consensus()).genesisBlock));
    },
    async lastFinalizedTime() {
      return (await consensus()).lastFinalizedTime ?? null;
    },
    async nextNonce(address) {
      return (await client.getNextAccountNonce(AccountAddress.fromBase58(address))).nonce.value;
    },
    async tokenDecimals(tokenId) {
      return (await client.getTokenInfo(TokenId.fromString(tokenId))).state.decimals;
    },
    async balances(address) {
      const info = await client.getAccountInfo(AccountAddress.fromBase58(address));
      const result = { CCD: info.accountAvailableBalance.microCcdAmount };
      for (const [name, spec] of Object.entries(ASSETS)) {
        if (spec.token === null) continue;
        result[name] = info.accountTokens.find((t) => t.id.value === spec.token)?.state.balance.value ?? 0n;
      }
      return result;
    },
    async submit(transaction) {
      return TransactionHash.toHexString(await client.sendTransaction(transaction));
    },
    async status(txHash) {
      let item;
      try {
        item = await client.getBlockItemStatus(TransactionHash.fromHexString(txHash));
      } catch (error) {
        if (error.code === 'NOT_FOUND') return { state: 'not_found' };
        throw error;
      }
      if (item.status === TransactionStatusEnum.Finalized) {
        return { state: 'finalized', success: !isRejectTransaction(item.outcome.summary) };
      }
      return { state: item.status === TransactionStatusEnum.Committed ? 'committed' : 'received' };
    },
  };
}
