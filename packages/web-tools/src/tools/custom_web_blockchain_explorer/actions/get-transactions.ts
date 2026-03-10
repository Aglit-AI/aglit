import type { BlockchainExplorerOutput } from '../shared/action-tool-types';

type GetTransactions = () => Promise<BlockchainExplorerOutput>;

export const runGetTransactionsAction = async (getTransactions: GetTransactions) =>
  getTransactions();
