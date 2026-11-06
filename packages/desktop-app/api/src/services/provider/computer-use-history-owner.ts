/** Native composition supplies this capability after verifying the installed
 * executable. A request, saved agent ID or claimed role cannot create it. */
export type ComputerUseHistoryOwner = Readonly<{
  profileRoot: string; deviceId: string; employeeId: string;
  ownerId: string; email: string; sessionId: string;
}>;
const root = globalThis as typeof globalThis & {
  __aglitComputerUseHistoryOwnerV1?: { profileRoot: string; read(): Promise<ComputerUseHistoryOwner> };
};
export function mountComputerUseHistoryOwner(profileRoot: string, read: () => Promise<ComputerUseHistoryOwner>) {
  if (root.__aglitComputerUseHistoryOwnerV1) throw Error('Computer Use history owner already mounted');
  const entry = { profileRoot, read };
  root.__aglitComputerUseHistoryOwnerV1 = entry;
  return () => { if (root.__aglitComputerUseHistoryOwnerV1 === entry) delete root.__aglitComputerUseHistoryOwnerV1; };
}
export async function readComputerUseHistoryOwner(profileRoot: string, deviceId: string, employeeId: string) {
  const entry = root.__aglitComputerUseHistoryOwnerV1;
  if (!entry || entry.profileRoot !== profileRoot) return null;
  const denied = () => Object.assign(Error('Original Computer Use history owner required'), { status: 403 });
  let owner: ComputerUseHistoryOwner;
  try { owner = await entry.read(); } catch (error) {
    // Keep the public denial generic; report only closed, non-secret native stages.
    const message = error instanceof Error ? error.message : '';
    const stage = message === 'Original Computer Use installation required' ? 'installation'
      : message === 'Original registered Computer Use owner required' ? 'registration'
      : message === 'Model account owner sign-in required' ? 'account'
      : message === 'Installed employee profile unavailable' ? 'employee' : 'unavailable';
    console.warn('[ComputerUseHistoryOwner] Native owner unavailable', { stage });
    throw denied();
  }
  if (!owner || root.__aglitComputerUseHistoryOwnerV1 !== entry || owner.profileRoot !== profileRoot ||
      owner.deviceId !== deviceId || owner.employeeId !== employeeId || !owner.ownerId || !owner.sessionId || !owner.email)
    throw denied();
  return owner;
}
