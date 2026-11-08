import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { retainMobileRuntimeState } from '../voice/retainMobileRuntimeState';
import { API_BASE_URL } from '../config/mobileRuntimeConfig';
import { readMobileAccountServer } from '../config/accountServerSelection';

export const DEVICE_LOCAL_NAMESPACE = 'e97c8d4f8edae5c6a7a6f7f44bd83189f2345e95961ec46aa659269e62ed31d5';
export type VerifiedComputerAccount = Readonly<{accountId: string; issuer: string; assertCurrent(): void}>;
export type GuestComputerIdentity = Readonly<{id: string; employeeId: string; deviceId: string; createdAt: number; name: string; appearance: number; providerNamespace: string}>;
export type GuestAdmissionIntent = GuestComputerIdentity & Readonly<{version: 1; issuer: string; nonce: string; requestedAt: number; expectedOwnerNamespace?: string}>;
export type GuestComputerClaim = GuestAdmissionIntent & Readonly<{ownerNamespace: string; claimedAt: number}>;
const prefix = 'aglit_on_device_computer_v1_';
const intentKey = prefix + 'device_local_admission_intent_v1';
const indexKey = prefix + 'device_local_claim_ids_v1';
const claimKey = (id: string) => prefix + 'device_local_claim_' + id + '_v1';
type ProviderHomeClaim = Readonly<{version: 1; namespace: string; ownerNamespace: string; issuer: string; nonce: string}>;
const homeKey = (namespace: string) => prefix + 'device_local_home_claim_' + namespace + '_v1';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const state = retainMobileRuntimeState('device-local-computer-admission:v1', () => ({claims: new Map<string, GuestComputerClaim>(), homes: new Map<string, ProviderHomeClaim>(), pending: Promise.resolve() as Promise<unknown>}));
const initialServerSelection = readMobileAccountServer();
const configuredIssuer = new URL(API_BASE_URL).origin;
export function nativeComputerIssuer() {
  const selected = readMobileAccountServer();
  if (selected.origin !== initialServerSelection.origin || selected.revision !== initialServerSelection.revision) throw Error('Native account server changed');
  return configuredIssuer;
}
const serial = <T,>(operation: () => Promise<T>) => {
  const next = state.pending.catch(() => undefined).then(operation);
  state.pending = next.then(() => undefined, () => undefined);
  return next;
};
const write = (key: string, value: unknown) => SecureStore.setItemAsync(key, JSON.stringify(value), {keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY});
function issuer(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try { const url = new URL(value); return url.origin === value && (url.protocol === 'https:' || url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)); }
  catch { return false; }
}
function intent(value: unknown): value is GuestAdmissionIntent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return v.version === 1 && typeof v.id === 'string' && uuid.test(v.id) && typeof v.employeeId === 'string' && uuid.test(v.employeeId) &&
    typeof v.deviceId === 'string' && /^mobile-[a-f0-9-]{36}$/.test(v.deviceId) && Number.isSafeInteger(v.createdAt) && Number(v.createdAt) >= 0 &&
    typeof v.providerNamespace === 'string' && /^[a-f0-9]{64}$/.test(v.providerNamespace) &&
    typeof v.name === 'string' && !!v.name.trim() && v.name.length <= 120 && !/[\u0000-\u001f]/.test(v.name) &&
    Number.isInteger(v.appearance) && Number(v.appearance) >= 0 && Number(v.appearance) < 32 && issuer(v.issuer) &&
    (v.expectedOwnerNamespace === undefined || typeof v.expectedOwnerNamespace === 'string' && /^[a-f0-9]{64}$/.test(v.expectedOwnerNamespace) && v.expectedOwnerNamespace !== DEVICE_LOCAL_NAMESPACE) &&
    typeof v.nonce === 'string' && uuid.test(v.nonce) && Number.isSafeInteger(v.requestedAt) && Number(v.requestedAt) > 0;
}
export async function readGuestAdmissionIntent(): Promise<GuestAdmissionIntent | null> {
  const saved = await SecureStore.getItemAsync(intentKey);
  if (saved === null) return null;
  const value: unknown = JSON.parse(saved);
  if (!intent(value) || Object.keys(value).some(key => !['version', 'id', 'employeeId', 'deviceId', 'createdAt', 'name', 'appearance', 'providerNamespace', 'issuer', 'nonce', 'requestedAt', 'expectedOwnerNamespace'].includes(key))) throw Error('Invalid native employee admission intent');
  if (value.requestedAt > Date.now() + 300000) return null;
  if (Date.now() - value.requestedAt > 86400000) {
    const committed = await readProviderHomeClaim(value.providerNamespace);
    if (!committed || committed.nonce !== value.nonce) return null;
  }
  return Object.freeze(value);
}
export async function readGuestComputerClaim(id: string): Promise<GuestComputerClaim | null> {
  if (!uuid.test(id)) throw Error('Original native employee required');
  const saved = await SecureStore.getItemAsync(claimKey(id));
  if (saved === null) return null;
  const value: unknown = JSON.parse(saved);
  if (!intent(value) || !('ownerNamespace' in value) || typeof value.ownerNamespace !== 'string' || !/^[a-f0-9]{64}$/.test(value.ownerNamespace) ||
      value.ownerNamespace === DEVICE_LOCAL_NAMESPACE || value.expectedOwnerNamespace !== undefined && value.expectedOwnerNamespace !== value.ownerNamespace || !('claimedAt' in value) || !Number.isSafeInteger(value.claimedAt) || value.id !== id ||
      Object.keys(value).some(key => !['version', 'id', 'employeeId', 'deviceId', 'createdAt', 'name', 'appearance', 'providerNamespace', 'issuer', 'nonce', 'requestedAt', 'ownerNamespace', 'claimedAt', 'expectedOwnerNamespace'].includes(key))) throw Error('Invalid native employee owner claim');
  const claim = Object.freeze(value as GuestComputerClaim);
  state.claims.set(id, claim);
  return claim;
}
export const cachedGuestComputerClaim = (id: string) => state.claims.get(id);
export const cachedProviderHomeClaim = (namespace: string) => state.homes.get(namespace);
export async function readProviderHomeClaim(namespace: string): Promise<ProviderHomeClaim | null> {
  if (!/^[a-f0-9]{64}$/.test(namespace)) throw Error('Original native home required');
  const saved = await SecureStore.getItemAsync(homeKey(namespace));
  if (saved === null) return null;
  const value = JSON.parse(saved) as Record<string, unknown>;
  if (!value || value.version !== 1 || value.namespace !== namespace || typeof value.ownerNamespace !== 'string' || !/^[a-f0-9]{64}$/.test(value.ownerNamespace) ||
      value.ownerNamespace === DEVICE_LOCAL_NAMESPACE || !issuer(value.issuer) || typeof value.nonce !== 'string' || !uuid.test(value.nonce) ||
      Object.keys(value).some(key => !['version', 'namespace', 'ownerNamespace', 'issuer', 'nonce'].includes(key))) throw Error('Invalid native provider home claim');
  const claim = Object.freeze(value as ProviderHomeClaim);
  state.homes.set(namespace, claim);
  return claim;
}
export async function guestClaimIds() {
  const saved = await SecureStore.getItemAsync(indexKey);
  const value: unknown = saved === null ? [] : JSON.parse(saved);
  if (!Array.isArray(value) || value.length > 32 || value.some(id => typeof id !== 'string' || !uuid.test(id))) throw Error('Invalid native employee claim index');
  return [...new Set(value)] as string[];
}
/** Called only with an opaque registry-issued original guest identity, following a native user action. */
export function prepareGuestAdmission(identity: GuestComputerIdentity, origin: string, current: () => void, expectedOwnerNamespace?: string) {
  return serial(async () => {
    current();
    const value: GuestAdmissionIntent = {...identity, version: 1, issuer: origin, nonce: Crypto.randomUUID(), requestedAt: Date.now(), ...(expectedOwnerNamespace !== undefined ? {expectedOwnerNamespace} : {})};
    if (!intent(value)) throw Error('Original native employee identity unavailable');
    if (await readGuestComputerClaim(identity.id)) throw Error('This employee already belongs to an account');
    current(); await write(intentKey, value);
    try { current(); } catch (error) { await SecureStore.deleteItemAsync(intentKey); throw error; }
    return Object.freeze(value);
  });
}
/** The protected claim is the commit point. Same-intent interrupted claims may resume; owner changes never can. */
export function commitGuestAdmission(request: GuestAdmissionIntent, authority: VerifiedComputerAccount) {
  return serial(async () => {
    authority.assertCurrent();
    if (!authority.accountId || authority.issuer !== request.issuer || authority.issuer !== nativeComputerIssuer() || !issuer(authority.issuer)) throw Error('Native employee account changed');
    const ownerNamespace = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, authority.accountId.trim().toLowerCase());
    authority.assertCurrent();
    const pending = await readGuestAdmissionIntent();
    authority.assertCurrent();
    if (!pending || pending.nonce !== request.nonce || pending.id !== request.id) throw Error('Native employee admission changed');
    if (pending.expectedOwnerNamespace !== request.expectedOwnerNamespace || pending.expectedOwnerNamespace && pending.expectedOwnerNamespace !== ownerNamespace) throw Error('Native employee account changed');
    const existing = await readGuestComputerClaim(request.id);
    authority.assertCurrent();
    const home = await readProviderHomeClaim(request.providerNamespace);
    authority.assertCurrent();
    if (home && (home.ownerNamespace !== ownerNamespace || home.issuer !== authority.issuer)) throw Error('This provider home already belongs to an account');
    if (existing) {
      if (!home || existing.ownerNamespace !== ownerNamespace || existing.issuer !== authority.issuer || existing.nonce !== request.nonce) throw Error('This employee already belongs to an account');
      return existing;
    }
    if (ownerNamespace === DEVICE_LOCAL_NAMESPACE) throw Error('A verified account is required');
    const ids = await guestClaimIds();
    authority.assertCurrent();
    if (!ids.includes(request.id) && ids.length >= 32) throw Error('Native employee claim limit reached');
    if (!ids.includes(request.id)) await write(indexKey, [...ids, request.id]);
    authority.assertCurrent();
    if (!home) {
      const claimedHome: ProviderHomeClaim = Object.freeze({version: 1, namespace: request.providerNamespace, ownerNamespace, issuer: authority.issuer, nonce: request.nonce});
      await write(homeKey(request.providerNamespace), claimedHome);
      state.homes.set(request.providerNamespace, claimedHome);
      authority.assertCurrent();
    }
    const claim: GuestComputerClaim = Object.freeze({...pending, ownerNamespace, claimedAt: Date.now()});
    await write(claimKey(request.id), claim);
    state.claims.set(request.id, claim);
    authority.assertCurrent();
    return claim;
  });
}
export function finishGuestAdmission(nonce: string) {
  return serial(async () => {
    const pending = await readGuestAdmissionIntent();
    if (pending?.nonce === nonce) await SecureStore.deleteItemAsync(intentKey);
  });
}
