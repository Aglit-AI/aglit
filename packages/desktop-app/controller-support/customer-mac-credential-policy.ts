/** Private native factory policy. It never authorizes accounts, hosts or tools. */
export type CustomerMacCredentialPolicy = 'shared-admin-v1';
const unavailable = () => new Error('Source-bound native Mac credential policy required');
export function isSharedAdmin(value: { credentialPolicy?: unknown }): boolean {
  if (!Object.hasOwn(value, 'credentialPolicy')) return false;
  if (value.credentialPolicy !== 'shared-admin-v1') throw unavailable();
  return true;
}
export function customerMacGuestUser(value: { credentialPolicy?: unknown }): 'admin' | 'aglit' {
  return isSharedAdmin(value) ? 'admin' : 'aglit';
}
export function assertCustomerMacCredential(value: { credentialPolicy?: unknown }, bytes: Readonly<Buffer>): void {
  if (!Buffer.isBuffer(bytes)) throw unavailable();
  if (isSharedAdmin(value)) {
    if (bytes.length !== 5 || !bytes.equals(Buffer.from('admin', 'ascii'))) throw unavailable();
  } else if (bytes.length !== 64 || !bytes.every(c => (c >= 48 && c <= 57) ||
    (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 45 || c === 95)) throw unavailable();
}
