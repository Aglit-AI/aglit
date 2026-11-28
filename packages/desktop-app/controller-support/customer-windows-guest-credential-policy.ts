import schema from '../../host-app/schema/customer-windows-guest-credential-policy.schema.json';

export type CustomerWindowsGuestUser = 'aglit' | 'admin';
const policy = schema.$defs;
/** Explicit product policy for NEW customer guests; never apply to an existing record. */
export const customerWindowsDefaultGuestCredential = Object.freeze({
  user: policy.defaultUser.const as 'admin',
  password: policy.defaultPassword.const,
  credentialPolicy: policy.defaultPolicy.const as 'shared-admin-v1',
});
export const validCustomerWindowsChosenPassword = (value: unknown): value is string =>
  typeof value === 'string' && value.length >= policy.chosenPassword.minLength &&
  value.length <= policy.chosenPassword.maxLength && new RegExp(policy.chosenPassword.pattern).test(value);

export function validCustomerWindowsGuestCredential(value: {
  user: unknown; password: unknown; credentialPolicy?: unknown;
}): boolean {
  if (value.user === policy.legacyUser.const)
    return value.credentialPolicy === undefined && validCustomerWindowsChosenPassword(value.password);
  return value.user === policy.defaultUser.const && value.credentialPolicy === policy.defaultPolicy.const &&
    (value.password === policy.defaultPassword.const || validCustomerWindowsChosenPassword(value.password));
}
