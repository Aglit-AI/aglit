export const WINDOWS_STORE_ANNUAL_PRODUCT = Object.freeze({ storeId: '9NRRSX6GNSL0', productId: 'ai.aglit.host.yearly', billingPeriod: 'year' } as const);
export type WindowsStoreBillingRequest =
  | { action: 'catalog' }
  | { action: 'purchase' | 'restore'; serviceTicket: string; publisherUserId: string };
export type WindowsStoreBillingResult = { price?: string; trialAvailable?: boolean; storeId?: typeof WINDOWS_STORE_ANNUAL_PRODUCT.storeId; billingPeriod?: typeof WINDOWS_STORE_ANNUAL_PRODUCT.billingPeriod; storeKey?: string; cancelled?: boolean };
export function parseWindowsStoreBillingRequest(value: unknown): WindowsStoreBillingRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid Store request');
  const input = value as Record<string, unknown>;
  if (input.action === 'catalog' && Object.keys(input).length === 1) return { action: 'catalog' };
  if ((input.action !== 'purchase' && input.action !== 'restore') ||
      Object.keys(input).sort().join(',') !== 'action,publisherUserId,serviceTicket' ||
      typeof input.serviceTicket !== 'string' || input.serviceTicket.length < 32 || input.serviceTicket.length > 32768 ||
      !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(input.serviceTicket) ||
      typeof input.publisherUserId !== 'string' || !/^[a-f0-9]{64}$/.test(input.publisherUserId)) throw new Error('Invalid Store request');
  return { action: input.action, serviceTicket: input.serviceTicket, publisherUserId: input.publisherUserId };
}
