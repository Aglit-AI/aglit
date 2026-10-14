/** Private execution receipts, issued only after authenticated registry admission.
 * The managed VM is the isolation boundary. Persisted profile IDs and serialized
 * tool inputs cannot manufacture these short-lived backend capabilities. */
const grantBrand = Symbol('native-io-policy');
export type NativeIoPolicyGrant = Readonly<{ [grantBrand]: true }>;
const issuedGrants = new WeakMap<object, { purpose: 'terminal' | 'patch'; expiresAt: number }>();
export function issueNativeVmGrant(purpose: 'terminal' | 'patch'): NativeIoPolicyGrant {
  const grant = Object.freeze({ [grantBrand]: true as const });
  issuedGrants.set(grant, { purpose, expiresAt: Date.now() + 60000 });
  return grant;
}
export function isNativeVmGrant(grant: unknown, patchOnlyCommand = false): grant is NativeIoPolicyGrant {
  if (typeof grant !== 'object' || grant === null) return false;
  const receipt = issuedGrants.get(grant);
  if (!receipt || receipt.expiresAt <= Date.now()) return false;
  return receipt.purpose === 'terminal' || (receipt.purpose === 'patch' && patchOnlyCommand);
}
