import type { GeneratedActionHandler } from './types';
import { runGetTransactionsAction } from './get-transactions';
import { runGetAddressInfoAction } from './get-address-info';

export const GENERATED_ACTION_IDS = ['get_transactions', 'get_address_info'] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  get_transactions: runGetTransactionsAction,
  get_address_info: runGetAddressInfoAction,
};
