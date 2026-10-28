import type { MobileBillingEnv, StoreSubscription } from './mobile-subscription-service';
import { billingAccountIds, StorePurchaseError } from './mobile-subscription-service';

const WINDOWS_SUBSCRIPTION_PRODUCTS = {
  monthly: { storeId: '9PK11WMNKCJX', billingPeriod: 'month' },
  yearly: { storeId: '9NRRSX6GNSL0', billingPeriod: 'year' },
} as const;
export type WindowsSubscriptionPlan = keyof typeof WINDOWS_SUBSCRIPTION_PRODUCTS;
const WINDOWS_SUBSCRIPTION_STORE_IDS = new Set<string>(Object.values(WINDOWS_SUBSCRIPTION_PRODUCTS).map(product => product.storeId));
const KEY_AUDIENCE = 'https://purchase.mp.microsoft.com/v6.0/keys';
const KEY_PREFIX = 'http://schemas.microsoft.com/marketplace/2015/08/claims/key/';
const GUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
type StoreKeyClaims = { exp: number; publisherUserId: string };

/** Only these fixed audiences are permitted; publisher verification tokens never leave the service. */
async function microsoftToken(env: MobileBillingEnv, resource: 'https://onestore.microsoft.com' | 'https://onestore.microsoft.com/b2b/keys/create/purchase') {
  const { MICROSOFT_STORE_TENANT_ID: tenant, MICROSOFT_STORE_CLIENT_ID: client, MICROSOFT_STORE_CLIENT_SECRET: secret } = env;
  if (!tenant || !GUID.test(tenant) || !client || !GUID.test(client) || !secret) throw new Error('Microsoft Store service is not configured');
  const response = await fetch('https://login.microsoftonline.com/' + tenant + '/oauth2/token', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: client, client_secret: secret, resource }),
  });
  if (!response.ok) throw new Error('Microsoft Store service authentication unavailable');
  const result = await response.json() as { access_token?: unknown; expires_in?: unknown };
  if (typeof result.access_token !== 'string' || !result.access_token || result.access_token.length > 32768)
    throw new Error('Invalid Microsoft Store authentication response');
  return result.access_token;
}
export async function windowsSubscriptionSession(env: MobileBillingEnv, userId: string, plan: WindowsSubscriptionPlan = 'monthly') {
  if (plan !== 'monthly' && plan !== 'yearly') throw new StorePurchaseError('Invalid Microsoft Store plan');
  return { serviceTicket: await microsoftToken(env, 'https://onestore.microsoft.com/b2b/keys/create/purchase'),
    publisherUserId: (await billingAccountIds(userId)).googleAccountId, plan, ...WINDOWS_SUBSCRIPTION_PRODUCTS[plan] };
}
/** Decoding rejects mismatches early. It grants nothing: Microsoft must accept the exact signed key below. */
async function keyClaims(env: MobileBillingEnv, userId: string, key: string): Promise<StoreKeyClaims> {
  if (typeof key !== 'string' || key.length > 16384 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(key))
    throw new StorePurchaseError('Invalid Microsoft Store identity');
  let value: Record<string, unknown>;
  try {
    const encoded = key.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    value = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(encoded + '='.repeat((4 - encoded.length % 4) % 4)), c => c.charCodeAt(0))));
  } catch { throw new StorePurchaseError('Invalid Microsoft Store identity'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new StorePurchaseError('Invalid Microsoft Store identity');
  const now = Date.now() / 1000;
  const publisherUserId = (await billingAccountIds(userId)).googleAccountId;
  const normalizedClient = env.MICROSOFT_STORE_CLIENT_ID?.replace(/-/g, '').toLowerCase();
  if (value.aud !== KEY_AUDIENCE || value.iss !== KEY_AUDIENCE ||
      typeof value.exp !== 'number' || value.exp <= now || value.exp > now + 32 * 86400 ||
      typeof value.nbf !== 'number' || value.nbf > now + 60 ||
      typeof value[KEY_PREFIX + 'clientId'] !== 'string' ||
      (value[KEY_PREFIX + 'clientId'] as string).replace(/-/g, '').toLowerCase() !== normalizedClient ||
      value[KEY_PREFIX + 'userId'] !== publisherUserId)
    throw new StorePurchaseError('Microsoft Store identity does not belong to this account and publisher');
  return { exp: value.exp, publisherUserId };
}
async function microsoftJson(url: string, token: string, body: object) {
  const response = await fetch(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (response.status === 400 || response.status === 401 || response.status === 403 || response.status === 404)
    throw new StorePurchaseError('Microsoft Store could not verify this purchase. Restore it on the original account.');
  if (!response.ok) throw new Error('Microsoft Store verification unavailable');
  return response.json() as Promise<Record<string, any>>;
}
/** The recurrence ID has a permanent, transactional first-owner binding across every Aglit account. */
async function claimPurchase(env: MobileBillingEnv, userId: string, purchaseId: string) {
  if (!env.MOBILE_SUBSCRIPTION_EXPIRY) throw new Error('Subscription ownership registry unavailable');
  const id = env.MOBILE_SUBSCRIPTION_EXPIRY.idFromName('microsoft-subscription-owner:v1:' + purchaseId);
  const owner = env.MOBILE_SUBSCRIPTION_EXPIRY.get(id) as unknown as { claimMicrosoftPurchase(userId: string): Promise<boolean> };
  if (!await owner.claimMicrosoftPurchase(userId)) throw new StorePurchaseError('This subscription belongs to another Aglit account');
}
export async function verifyMicrosoftSubscription(env: MobileBillingEnv, userId: string, storeKey: string, expectedPurchaseId?: string): Promise<StoreSubscription> {
  const claims = await keyClaims(env, userId, storeKey);
  const token = await microsoftToken(env, 'https://onestore.microsoft.com');
  // Renew before expiry, never from the client-controlled refreshUri claim.
  if (claims.exp * 1000 < Date.now() + 7 * 86400000) {
    const renewed = await microsoftJson('https://purchase.mp.microsoft.com/v6.0/b2b/keys/renew', token, { serviceTicket: token, key: storeKey });
    if (typeof renewed.key !== 'string') throw new Error('Invalid Microsoft Store renewal response');
    await keyClaims(env, userId, renewed.key);
    storeKey = renewed.key;
  }
  const candidates: StoreSubscription[] = [];
  let continuationToken: string | undefined;
  for (let page = 0; page < 4; page++) {
    // Successful Microsoft processing authenticates the exact key; decoded client claims alone never authorize access.
    const response = await microsoftJson('https://purchase.mp.microsoft.com/v8.0/b2b/recurrences/query', token,
      { b2bKey: storeKey, pageSize: '100', ...(continuationToken ? { continuationToken } : {}) });
    if (!Array.isArray(response.items) || response.items.length > 100) throw new Error('Invalid Microsoft Store subscription response');
    for (const item of response.items) {
      if (!WINDOWS_SUBSCRIPTION_STORE_IDS.has(item.productId) || expectedPurchaseId && item.id !== expectedPurchaseId) continue;
      if (typeof item.id !== 'string' || !item.id || item.id.length > 512 || typeof item.recurrenceState !== 'string')
        throw new Error('Invalid Microsoft Store subscription');
      const expiresAt = Date.parse(item.expirationTime);
      if (!Number.isFinite(expiresAt)) throw new Error('Microsoft Store expiry unavailable');
      candidates.push({ store: 'microsoft', purchaseId: item.id, microsoftStoreKey: storeKey,
        productId: item.productId, expiresAt,
        active: ['Active', 'InDunning'].includes(item.recurrenceState) && expiresAt > Date.now(), verifiedAt: Date.now() });
    }
    if (!response.continuationToken) break;
    if (typeof response.continuationToken !== 'string' || response.continuationToken.length > 16384 || page === 3)
      throw new Error('Microsoft Store subscription page limit reached');
    continuationToken = response.continuationToken;
  }
  const record = candidates.sort((a, b) => Number(b.active) - Number(a.active) || b.expiresAt - a.expiresAt)[0];
  if (!record) throw new StorePurchaseError('No matching subscription found for this account and product');
  await claimPurchase(env, userId, record.purchaseId);
  return record;
}
