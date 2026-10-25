export type MacStoreBillingRequest =
  | { action: 'catalog' }
  | { action: 'purchase' | 'restore' | 'current'; appleAccountToken: string }
  | { action: 'finish'; transactionId: string };
export type MacStoreTransaction = { transactionId: string; purchaseId: string };
export type MacStoreBillingResult = { price?: string; trialAvailable?: boolean; transactions?: MacStoreTransaction[]; cancelled?: boolean; pending?: boolean; finished?: boolean };
export function parseMacStoreBillingRequest(value: unknown): MacStoreBillingRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid App Store request');
  const input = value as Record<string, unknown>, keys = Object.keys(input).sort().join(',');
  if (input.action === 'catalog' && keys === 'action') return { action: 'catalog' };
  if (input.action === 'finish' && keys === 'action,transactionId' && typeof input.transactionId === 'string' && /^[1-9][0-9]{0,19}$/.test(input.transactionId))
    return { action: 'finish', transactionId: input.transactionId };
  if (['purchase', 'restore', 'current'].includes(String(input.action)) && keys === 'action,appleAccountToken' && typeof input.appleAccountToken === 'string' &&
      /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(input.appleAccountToken))
    return { action: input.action as 'purchase' | 'restore' | 'current', appleAccountToken: input.appleAccountToken.toLowerCase() };
  throw new Error('Invalid App Store request');
}
