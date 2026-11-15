export type NativeCodexTokens = { accessToken: string; chatgptAccountId: string };
const valid = (value: unknown, max = 256): value is string => typeof value === 'string' &&
  value.length > 0 && value.length <= max && !/[\x00-\x20\x7f]/.test(value);

/** Native-only access tokens. Refresh ownership stays on the original account device. */
export async function createNativeCodexAccount(sessionId: string, connectionId: string, model: string) {
  const [{ container }, { FileStorageManager }, { currentModelOwner, userModelConnections }] = await Promise.all([
    import('tsyringe'), import('../core/file-storage-manager'), import('./user-model-connections'),
  ]);
  const storage = container.resolve(FileStorageManager);
  const owner = await currentModelOwner(storage);
  let identity: string | undefined;
  return { async tokens(): Promise<NativeCodexTokens> {
    const current = await currentModelOwner(storage);
    if (current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId)
      throw Error('Original model account owner changed');
    const credential = await (await userModelConnections(storage)).accessCredential(model, connectionId, sessionId, true);
    if (credential.provider !== 'codex' || credential.baseUrl !== 'https://chatgpt.com/backend-api/codex' ||
        !valid(credential.apiKey, 65536) || !valid(credential.upstreamAccountId) || !valid(credential.accountId) ||
        !Array.isArray(credential.models) || !credential.models.some(value => value.id === model && value.gatewayModel === model) ||
        credential.expiresAt !== undefined && (!Number.isFinite(credential.expiresAt) || credential.expiresAt <= Date.now()))
      throw Error('Selected native Codex OAuth account unavailable');
    const next = JSON.stringify([credential.ownerId, credential.accountId, credential.upstreamAccountId]);
    if (identity && identity !== next) throw Error('Original native Codex account changed');
    identity = next;
    return { accessToken: credential.apiKey, chatgptAccountId: credential.upstreamAccountId };
  } };
}
