import { accountModelDefault } from '@aglit-ai/host-setup-shared/contracts/account-model-default';

export class CodexAccountCatalogError extends Error {
  constructor(readonly reason: 'http' | 'transport' | 'invalid-response', readonly httpStatus?: number) {
    super('Connected account model catalog unavailable');
  }
}
export class CodexAccountAuthorizationError extends CodexAccountCatalogError {
  constructor() { super('http', 401); this.message = 'Connected account authorization expired'; }
}

/** Native account capability only. Never accepts renderer credentials or URLs. */
export async function readCodexAccountModels(credential: Buffer, signal: AbortSignal, assertOwner: () => Promise<unknown>) {
  await assertOwner(); signal.throwIfAborted();
  const auth = JSON.parse(credential.toString('utf8'));
  const tokens = auth?.tokens;
  if (auth?.OPENAI_API_KEY || !tokens || typeof tokens.access_token !== 'string' || !tokens.access_token ||
      /[\r\n]/.test(tokens.access_token) || (tokens.account_id != null &&
      (typeof tokens.account_id !== 'string' || /[\r\n]/.test(tokens.account_id)))) throw new Error('ChatGPT account required');
  // Match the repository's bundled @openai/codex version.
  const lifetime = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
  const response = await fetch('https://chatgpt.com/backend-api/codex/models?client_version=0.159.2', {
    redirect: 'error', signal: lifetime,
    headers: { authorization: 'Bearer ' + tokens.access_token,
      ...(tokens.account_id ? { 'ChatGPT-Account-ID': tokens.account_id } : {}) },
  }).catch(() => { throw new CodexAccountCatalogError('transport'); });
  if (!response.ok) { await response.body?.cancel(); if (response.status === 401) throw new CodexAccountAuthorizationError(); throw new CodexAccountCatalogError('http', response.status); }
  const reader = response.body?.getReader();
  if (!reader) throw new CodexAccountCatalogError('invalid-response');
  const chunks: Uint8Array[] = []; let size = 0;
  let data: any;
  try {
    for (;;) {
      const next = await reader.read(); if (next.done) break;
      size += next.value.byteLength;
      if (size > 1048576) throw new Error('Connected account model catalog unavailable');
      chunks.push(next.value);
    }
    data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally { await reader.cancel().catch(() => undefined); }
  if (!Array.isArray(data?.models) || data.models.length > 512) throw new Error('Invalid account model catalog');
  const seen = new Set<string>();
  const models = data.models.filter((model: any) => model.visibility === 'list' && model.supported_in_api !== false)
    .map((model: any) => {
      if (typeof model.slug !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(model.slug) || seen.has(model.slug))
        throw new Error('Invalid account model catalog');
      seen.add(model.slug);
      return { id: model.slug, name: typeof model.display_name === 'string' && model.display_name.length <= 200 ? model.display_name : model.slug,
        priority: typeof model.priority === 'number' && Number.isFinite(model.priority) ? model.priority : Number.MAX_SAFE_INTEGER };
    }).sort((a: { priority: number }, b: { priority: number }) => a.priority - b.priority);
  let unpaid = false;
  try {
    const claims = JSON.parse(Buffer.from(tokens.id_token.split('.')[1], 'base64url').toString('utf8'));
    unpaid = claims?.['https://api.openai.com/auth']?.chatgpt_plan_type === 'free';
  } catch { /* Unknown plans use the catalog recommendation. Claims never grant access. */ }
  await assertOwner(); signal.throwIfAborted();
  return { provider: 'codex' as const, status: 'connected' as const,
    models: models.map(({ id, name }: { id: string; name: string }) => ({ id, name })),
    defaultModel: accountModelDefault('codex', models, { unpaid, recommended: models[0]?.id }) };
}
