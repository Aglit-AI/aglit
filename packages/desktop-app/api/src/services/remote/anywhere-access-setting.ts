type Owner = { userId: string; deviceId: string };
type AccessResult = { publicUrl?: string; requireTwoFactor: boolean };
export type AnywhereAccessSettingDependencies = {
  account: () => Promise<{ userId: string; email?: string }>;
  computerUse: boolean;
  deviceId: () => Promise<string>;
  owner: () => Promise<Owner | null | undefined>;
  rememberOwner: (owner: Owner) => Promise<unknown>;
  apply: (userId: string, enabled: boolean, requireTwoFactor?: true) => Promise<AccessResult>;
};
export class AnywhereAccessSettingError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

/** Shared owner-authorized operation for tools, settings and the native CLI. */
export async function changeAnywhereAccessSetting(body: unknown, deps: AnywhereAccessSettingDependencies) {
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).some(key => key !== 'enableAnywhereAccess' && key !== 'requireTwoFactor'))
    throw new AnywhereAccessSettingError(400, 'Unknown Anywhere Access setting');
  const { enableAnywhereAccess, requireTwoFactor } = body as Record<string, unknown>;
  if (typeof enableAnywhereAccess !== 'boolean')
    throw new AnywhereAccessSettingError(400, 'Invalid enableAnywhereAccess. Must be a boolean');
  if (requireTwoFactor !== undefined && requireTwoFactor !== true)
    throw new AnywhereAccessSettingError(400, 'Security codes are required and cannot be disabled');
  let session: { userId: string; email?: string };
  try { session = await deps.account(); }
  catch { throw new AnywhereAccessSettingError(401, 'Aglit account session expired. Sign in again.'); }
  if (deps.computerUse) {
    const deviceId = await deps.deviceId();
    const owner = await deps.owner();
    if (owner && (owner.userId !== session.userId || owner.deviceId !== deviceId))
      throw new AnywhereAccessSettingError(403, 'Sign in as this Computer Use installation owner before changing remote access.');
    if (enableAnywhereAccess) await deps.rememberOwner({ userId: session.userId, deviceId });
  }
  const result = await deps.apply(session.userId, enableAnywhereAccess, requireTwoFactor as true | undefined);
  return { success: true as const, message: 'Anywhere access setting updated successfully',
    enableAnywhereAccess, publicUrl: result.publicUrl, requireTwoFactor: result.requireTwoFactor };
}
