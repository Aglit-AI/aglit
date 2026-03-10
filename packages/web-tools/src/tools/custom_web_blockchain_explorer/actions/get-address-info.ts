import type { BlockchainExplorerOutput } from '../shared/action-tool-types';

type GetAddressInfo = () => Promise<BlockchainExplorerOutput>;

export const runGetAddressInfoAction = async (getAddressInfo: GetAddressInfo) => getAddressInfo();
