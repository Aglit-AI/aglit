import type { DeploymentEnv } from '../auth/deployment';
import { stripeWebStatus, type StripeWebEnv } from './stripe-web-billing';
import releasePolicy from '../../../host-setup-shared/src/billing/release-policy.json';
import type { DurableObjectNamespace, KVNamespace } from '@cloudflare/workers-types';
import type { MobileStoreSubscription } from '@aglit-ai/types';
import { UserInformationService } from '../core/services/user-information-service';
import { verifyMicrosoftSubscription } from './microsoft-subscription-service';
import { accountSubscriptionTrial } from './account-subscription-trial';

export const MOBILE_SUBSCRIPTION_PRODUCT = 'ai.aglit.anywhere.monthly';
export const MAC_SUBSCRIPTION_PRODUCT = MOBILE_SUBSCRIPTION_PRODUCT;
// Retain verification of existing purchases from the retired standalone Mac record.
const LEGACY_MAC_SUBSCRIPTION_PRODUCT = 'ai.aglit.desktop.monthly';
const PACKAGE_ID = 'ai.aglit.mobile';
export type MobileStore = 'apple' | 'google' | 'microsoft';
export type StoreSubscription = MobileStoreSubscription;
export type MobileBillingEnv = StripeWebEnv & DeploymentEnv & {
  TEAM_ACCESS_STATE?: DurableObjectNamespace;
  MOBILE_SUBSCRIPTION_EXPIRY?: DurableObjectNamespace;
  USER_REGISTRY: KVNamespace;
  EMAIL_TO_USER_ID: KVNamespace;
  APP_STORE_SERVER_ISSUER_ID?: string;
  APP_STORE_SERVER_KEY_ID?: string;
  APP_STORE_SERVER_PRIVATE_KEY?: string;
  APP_STORE_SERVER_ENVIRONMENT?: string;
  /** Retired standalone Mac record, used only to refresh historical purchases. No default. */
  APP_STORE_MAC_APP_ID?: string;
  GOOGLE_PLAY_SERVICE_ACCOUNT_JSON?: string;
  MICROSOFT_STORE_TENANT_ID?: string;
  MICROSOFT_STORE_CLIENT_ID?: string;
  MICROSOFT_STORE_CLIENT_SECRET?: string;
};
export class StorePurchaseError extends Error {
  constructor(message: string, readonly storeCode?: number) { super(message); }
}
const encoder = new TextEncoder();
const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const encode = (value: unknown) => base64url(encoder.encode(JSON.stringify(value)));
export async function billingAccountIds(userId: string) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(`aglit-mobile-billing:v1:${userId}`)));
  const googleAccountId = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  const uuid = digest.slice(0, 16); uuid[6] = (uuid[6] & 15) | 80; uuid[8] = (uuid[8] & 63) | 128;
  const hex = Array.from(uuid, byte => byte.toString(16).padStart(2, '0')).join('');
  return { googleAccountId, appleAccountToken: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}` };
}
export function billingState(env: MobileBillingEnv, userId: string) {
  const users = new UserInformationService(env.USER_REGISTRY, env.EMAIL_TO_USER_ID);
  return {
    readAccount: async () => (await users.getUser(userId)).user,
    readStoreSubscriptions: async (): Promise<StoreSubscription[]> => {
      const { user } = await users.getUser(userId);
      return Object.values(user.mobileSubscriptions ?? {}).filter((record): record is StoreSubscription => Boolean(record));
    },
    writeStoreSubscription: async (record: StoreSubscription) => {
      const { user } = await users.getUser(userId);
      const slot = record.store === 'apple' && record.productId === LEGACY_MAC_SUBSCRIPTION_PRODUCT ? 'appleMac' : record.store;
      const subscriptions = { ...user.mobileSubscriptions, [slot]: record };
      const current = user.mobileSubscriptions?.[slot];
      if ((current?.verifiedAt ?? 0) >= record.verifiedAt ||
          current && current.purchaseId !== record.purchaseId && current.expiresAt >= record.expiresAt) return;
      await users.updateUser(userId, { mobileSubscriptions: subscriptions,
        hasSubscription: Object.values(subscriptions).some(value => value?.active && value.expiresAt > Date.now()) });
    },
  };
}
async function signJwt(pem: string, algorithm: 'ES256' | 'RS256', header: object, payload: object) {
  const der = Uint8Array.from(atob(pem.replace(/-----[^-]+-----|\s/g, '')), c => c.charCodeAt(0));
  const importAlgorithm = algorithm === 'ES256' ? { name: 'ECDSA', namedCurve: 'P-256' } : { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
  const key = await crypto.subtle.importKey('pkcs8', der, importAlgorithm, false, ['sign']);
  const data = `${encode(header)}.${encode(payload)}`;
  const signature = await crypto.subtle.sign(algorithm === 'ES256' ? { name: 'ECDSA', hash: 'SHA-256' } : { name: 'RSASSA-PKCS1-v1_5' }, key, encoder.encode(data));
  return `${data}.${base64url(new Uint8Array(signature))}`;
}
async function storeJson(url: string, token: string, options: RequestInit = {}) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(10000), headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...options.headers } });
  if (response.status === 404 || response.status === 410) {
    const error = await response.json().catch(() => null) as { errorCode?: number } | null;
    throw new StorePurchaseError('Store purchase not found', error?.errorCode);
  }
  if (!response.ok) throw new Error(`Store verification unavailable (${response.status})`);
  return response.json() as Promise<any>;
}
/** Decode only JWS obtained directly from the authenticated Apple Server API over TLS, never client JWS. */
function appleServerPayload(jws: string) {
  const parts = jws.split('.');
  if (parts.length !== 3) throw new Error('Invalid Apple server response');
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))));
}
async function verifyApple(env: MobileBillingEnv, userId: string, purchaseId: string, legacyMac = false): Promise<StoreSubscription> {
  const bundleId = legacyMac ? 'ai.aglit.desktop.store' : PACKAGE_ID;
  const productId = legacyMac ? LEGACY_MAC_SUBSCRIPTION_PRODUCT : MOBILE_SUBSCRIPTION_PRODUCT;
  if (legacyMac && !/^[1-9][0-9]{0,19}$/.test(env.APP_STORE_MAC_APP_ID ?? '')) throw new Error('Mac App Store identity unavailable');
  if (!env.APP_STORE_SERVER_ISSUER_ID || !env.APP_STORE_SERVER_KEY_ID || !env.APP_STORE_SERVER_PRIVATE_KEY) throw new Error('Apple server credentials unavailable');
  const now = Math.floor(Date.now() / 1000);
  const token = await signJwt(env.APP_STORE_SERVER_PRIVATE_KEY, 'ES256', { alg: 'ES256', kid: env.APP_STORE_SERVER_KEY_ID, typ: 'JWT' },
    { iss: env.APP_STORE_SERVER_ISSUER_ID, iat: now, exp: now + 300, aud: 'appstoreconnect-v1', bid: bundleId });
  let environment = env.APP_STORE_SERVER_ENVIRONMENT === 'Sandbox' ? 'Sandbox' : 'Production';
  const request = () => storeJson(`${environment === 'Sandbox' ? 'https://api.storekit-sandbox.apple.com' : 'https://api.storekit.apple.com'}/inApps/v1/subscriptions/${encodeURIComponent(purchaseId)}`, token);
  let result;
  try { result = await request(); }
  catch (error) {
    // TestFlight transactions live in sandbox. Only Apple's exact not-found code permits a retry.
    if (environment !== 'Production' || !(error instanceof StorePurchaseError) || error.storeCode !== 4040010) throw error;
    environment = 'Sandbox';
    result = await request();
  }
  const account = await billingAccountIds(userId);
  if (String(result.appAppleId) !== (legacyMac ? env.APP_STORE_MAC_APP_ID : '6754395814') || result.bundleId !== bundleId || result.environment !== environment)
    throw new StorePurchaseError('Purchase does not belong to the configured Apple app');
  const candidates: StoreSubscription[] = [];
  for (const group of result.data ?? []) for (const entry of group.lastTransactions ?? []) {
    const transaction = appleServerPayload(entry.signedTransactionInfo);
    if (transaction.bundleId !== bundleId || transaction.productId !== productId ||
        transaction.appAccountToken?.toLowerCase() !== account.appleAccountToken || transaction.environment !== environment) continue;
    const expiresAt = Number(transaction.expiresDate);
    if (!Number.isFinite(expiresAt)) throw new Error('Apple expiry unavailable');
    candidates.push({ store: 'apple', purchaseId: transaction.originalTransactionId, productId,
      expiresAt, active: entry.status === 1 && !transaction.revocationDate && expiresAt > Date.now(), verifiedAt: Date.now() });
  }
  if (!candidates.length) throw new StorePurchaseError('Purchase does not belong to this account and product');
  return candidates.sort((a, b) => Number(b.active) - Number(a.active) || b.expiresAt - a.expiresAt)[0];
}
async function verifyGoogle(env: MobileBillingEnv, userId: string, purchaseId: string): Promise<StoreSubscription> {
  if (!env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON) throw new Error('Google Play server credentials unavailable');
  const account = JSON.parse(env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON);
  const now = Math.floor(Date.now() / 1000);
  const assertion = await signJwt(account.private_key, 'RS256', { alg: 'RS256', typ: 'JWT' },
    { iss: account.client_email, scope: 'https://www.googleapis.com/auth/androidpublisher', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 300 });
  const oauth = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', signal: AbortSignal.timeout(10000),
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }) });
  if (!oauth.ok) throw new Error('Google Play authentication unavailable');
  const { access_token: token } = await oauth.json() as { access_token: string };
  const result = await storeJson(`https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PACKAGE_ID}/purchases/subscriptionsv2/tokens/${encodeURIComponent(purchaseId)}`, token);
  if (result.externalAccountIdentifiers?.obfuscatedExternalAccountId !== (await billingAccountIds(userId)).googleAccountId)
    throw new StorePurchaseError('Purchase does not belong to this account');
  const item = result.lineItems?.find((line: any) => line.productId === MOBILE_SUBSCRIPTION_PRODUCT);
  if (!item) throw new StorePurchaseError('Unexpected subscription product');
  const expiresAt = Date.parse(item.expiryTime);
  if (!Number.isFinite(expiresAt)) throw new Error('Google Play expiry unavailable');
  const active = ['SUBSCRIPTION_STATE_ACTIVE', 'SUBSCRIPTION_STATE_CANCELED', 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD'].includes(result.subscriptionState) && expiresAt > Date.now();
  return { store: 'google', purchaseId, productId: MOBILE_SUBSCRIPTION_PRODUCT, expiresAt, active, verifiedAt: Date.now() };
}
export async function verifyStoreSubscription(env: MobileBillingEnv, userId: string, store: MobileStore, purchaseId: string, microsoftStoreKey?: string) {
  if (store === 'microsoft') {
    if (!microsoftStoreKey) throw new StorePurchaseError('Restore the Microsoft Store subscription on Windows');
    return verifyMicrosoftSubscription(env, userId, microsoftStoreKey, purchaseId);
  }
  if (store === 'apple') return verifyApple(env, userId, purchaseId);
  if (store === 'google') return verifyGoogle(env, userId, purchaseId);
  throw new StorePurchaseError('Unsupported subscription store');
}
export async function verifyMacStoreSubscription(env: MobileBillingEnv, userId: string, purchaseId: string) {
  if (!/^[1-9][0-9]{0,19}$/.test(purchaseId)) throw new StorePurchaseError('Invalid Apple purchase identifier');
  return verifyApple(env, userId, purchaseId);
}
export async function mobileSubscriptionStatus(env: MobileBillingEnv, user: { id: string; email: string }, schedule = true) {
  const state = billingState(env, user.id);
  const [account, ids] = await Promise.all([state.readAccount(), billingAccountIds(user.id)]);
  const stored = Object.values(account.mobileSubscriptions ?? {}).filter((record): record is StoreSubscription => Boolean(record));
  const verified: StoreSubscription[] = [];
  let verificationUnavailable: unknown;
  const verifySubscriptions = releasePolicy.purchasesEnabled || releasePolicy.paidAccessEnabled;
  for (const record of verifySubscriptions ? stored : []) {
    // Store APIs refresh at most once per minute; expiry is always enforced, even inside that interval.
    let current: StoreSubscription;
    try {
      const legacyMac = record.store === 'apple' && record.productId === LEGACY_MAC_SUBSCRIPTION_PRODUCT;
      if (legacyMac && !/^[1-9][0-9]{0,19}$/.test(env.APP_STORE_MAC_APP_ID ?? '')) throw new Error('Mac App Store identity unavailable');
      current = record.verifiedAt + 60000 > Date.now() && record.expiresAt > Date.now() ? record : legacyMac
        ? await verifyApple(env, user.id, record.purchaseId, true) : await verifyStoreSubscription(env, user.id, record.store, record.purchaseId, record.microsoftStoreKey);
    }
    catch (error) {
      if (error instanceof StorePurchaseError) current = { ...record, active: false, verifiedAt: Date.now() };
      else { verificationUnavailable = error; continue; }
    }
    await state.writeStoreSubscription(current);
    verified.push(current);
  }
  const trial = await accountSubscriptionTrial(env.USER_REGISTRY, account);
  const currentSubscriptions = verifySubscriptions ? verified : stored;
  const subscription = currentSubscriptions.filter(record => record.active && record.expiresAt > Date.now()).sort((a, b) => b.expiresAt - a.expiresAt)[0] ?? currentSubscriptions[0];
  const stripe = await stripeWebStatus(env, user.id, false, account.stripeWebBilling ?? null).catch(error => {
    if (account.stripeWebBilling?.active) verificationUnavailable = error;
    return null;
  });
  const stripeActive = Boolean(stripe?.active && stripe.expiresAt > Date.now());
  const hasSubscription = stripeActive || Boolean(subscription?.active && subscription.expiresAt > Date.now());
  if (releasePolicy.paidAccessEnabled && !trial.trialActive && !hasSubscription && verificationUnavailable) throw verificationUnavailable;
  const expiresAt = Math.max(trial.trialActive ? trial.trialExpiresAt! : 0, stripeActive ? stripe!.expiresAt : hasSubscription ? subscription!.expiresAt : 0) || null;
  if (schedule && releasePolicy.paidAccessEnabled) {
    if (!env.MOBILE_SUBSCRIPTION_EXPIRY) throw new Error('Subscription expiry scheduler unavailable');
    const scheduler = env.MOBILE_SUBSCRIPTION_EXPIRY.get(env.MOBILE_SUBSCRIPTION_EXPIRY.idFromName(`mobile-subscription:v1:${user.id}`)) as unknown as {
      schedule(userId: string, at: number): Promise<void>;
    };
    await scheduler.schedule(user.id, expiresAt ? Math.min(expiresAt, Date.now() + 60 * 60 * 1000) : Date.now() + 1000);
  }
  return { userId: user.id, hasSubscription, teamExempt: false as const, ...trial, entitled: !releasePolicy.paidAccessEnabled || hasSubscription || trial.trialActive, store: stripeActive ? 'stripe' as const : subscription?.store ?? null,
    expiresAt: releasePolicy.paidAccessEnabled ? expiresAt : null, productId: stripeActive ? env.STRIPE_WEB_PRO_PRICE_ID! : subscription?.productId ?? MOBILE_SUBSCRIPTION_PRODUCT, ...ids };
}
