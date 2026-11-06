/** Read only persisted session provenance; tool arguments never supply the requester. */
export function employeeTaskSessionRequester(config: unknown): string | undefined {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return undefined;
  const record = config as Record<string, unknown>;
  const remoteAuth = record.remoteAuth;
  const remoteEmail = remoteAuth && typeof remoteAuth === 'object' && !Array.isArray(remoteAuth) &&
    'userEmail' in remoteAuth ? remoteAuth.userEmail : undefined;
  const requester = remoteEmail ?? record.requestedByEmail;
  return typeof requester === 'string' ? requester.trim().toLowerCase() || undefined : undefined;
}
