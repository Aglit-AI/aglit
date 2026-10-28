export const WINDOWS_STORE_PRODUCTS = Object.freeze({
  monthly: Object.freeze({ storeId: '9PK11WMNKCJX', productId: 'ai.aglit.host.monthly', billingPeriod: 'month' } as const),
  yearly: Object.freeze({ storeId: '9NRRSX6GNSL0', productId: 'ai.aglit.host.yearly', billingPeriod: 'year' } as const),
});
export type WindowsStorePlan = keyof typeof WINDOWS_STORE_PRODUCTS;
export type WindowsStoreBillingRequest =
  | { action: 'catalog'; plan?: WindowsStorePlan }
  | { action: 'purchase'; plan?: WindowsStorePlan; serviceTicket: string; publisherUserId: string }
  | { action: 'restore'; serviceTicket: string; publisherUserId: string };
export type WindowsStoreBillingResult = { price?: string; trialAvailable?: boolean; plan?: WindowsStorePlan; storeId?: (typeof WINDOWS_STORE_PRODUCTS)[WindowsStorePlan]['storeId']; billingPeriod?: 'month' | 'year'; storeKey?: string; cancelled?: boolean };
export function parseWindowsStoreBillingRequest(value: unknown): WindowsStoreBillingRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid Store request');
  const input = value as Record<string, unknown>;
  const plan = input.plan === undefined ? 'monthly' : input.plan;
  if (plan !== 'monthly' && plan !== 'yearly') throw new Error('Invalid Store request');
  const keys = Object.keys(input).sort().join(',');
  if (input.action === 'catalog' && (keys === 'action' || keys === 'action,plan')) return { action: 'catalog', plan };
  if ((input.action !== 'purchase' && input.action !== 'restore') ||
      (keys !== 'action,publisherUserId,serviceTicket' && !(input.action === 'purchase' && keys === 'action,plan,publisherUserId,serviceTicket')) ||
      typeof input.serviceTicket !== 'string' || input.serviceTicket.length < 32 || input.serviceTicket.length > 32768 ||
      !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(input.serviceTicket) ||
      typeof input.publisherUserId !== 'string' || !/^[a-f0-9]{64}$/.test(input.publisherUserId)) throw new Error('Invalid Store request');
  return input.action === 'purchase' ? { action: 'purchase', plan, serviceTicket: input.serviceTicket, publisherUserId: input.publisherUserId }
    : { action: 'restore', serviceTicket: input.serviceTicket, publisherUserId: input.publisherUserId };
}
