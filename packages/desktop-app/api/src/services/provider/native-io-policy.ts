/** Private backend policy receipts. A JSON tool input or persisted ID cannot mint
 * one: only backend code after canonical profile authorization calls this issuer. */
const grantBrand = Symbol('native-io-policy');
export type NativeIoPolicyGrant = Readonly<{ [grantBrand]: true }>;
const issuedGrants = new WeakMap<object, { purpose: 'terminal' | 'patch'; expiresAt: number }>();
const hasExplicitWildcard = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(entry => typeof entry === 'string') && value.includes('*');

export function issueNativeUnrestrictedProfileGrant(profile: {
  executionMode?: string;
  enableNetworking?: boolean;
  networkAccess?: string;
  allowedReadDirectories?: string[];
  allowedWriteDirectories?: string[];
  allowedCommands?: string[];
}): NativeIoPolicyGrant {
  if (profile.enableNetworking === false || profile.networkAccess === 'none' || profile.networkAccess === 'proxy' || profile.executionMode !== 'unrestricted' || !hasExplicitWildcard(profile.allowedReadDirectories) ||
      !hasExplicitWildcard(profile.allowedWriteDirectories) || !hasExplicitWildcard(profile.allowedCommands)) {
    throw new Error('Native unrestricted execution requires an explicit backend profile grant');
  }
  const grant = Object.freeze({ [grantBrand]: true as const });
  issuedGrants.set(grant, { purpose: 'terminal', expiresAt: Date.now() + 60000 });
  return grant;
}
export function issueNativeUnrestrictedPatchGrant(profile: {
  allowedReadDirectories?: string[];
  allowedWriteDirectories?: string[];
}): NativeIoPolicyGrant {
  if (!hasExplicitWildcard(profile.allowedReadDirectories) || !hasExplicitWildcard(profile.allowedWriteDirectories)) {
    throw new Error('Native unrestricted patching requires an explicit backend file profile grant');
  }
  const grant = Object.freeze({ [grantBrand]: true as const });
  issuedGrants.set(grant, { purpose: 'patch', expiresAt: Date.now() + 60000 });
  return grant;
}
export function isNativeUnrestrictedProfileGrant(grant: unknown, patchOnlyCommand = false): grant is NativeIoPolicyGrant {
  if (typeof grant !== 'object' || grant === null) return false;
  const receipt = issuedGrants.get(grant);
  if (!receipt || receipt.expiresAt <= Date.now()) return false;
  return receipt.purpose === 'terminal' || (receipt.purpose === 'patch' && patchOnlyCommand);
}
