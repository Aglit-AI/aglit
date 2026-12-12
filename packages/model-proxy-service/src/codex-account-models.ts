import { readCodexBackendModelCatalog, parseCodexAccountModels } from '@aglit-ai/runtime-api/provider/codex-model-catalog';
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
  let data;
  try {
    data = await readCodexBackendModelCatalog({ accessToken: tokens.access_token,
      accountId: tokens.account_id, signal, assertOwner });
  } catch (error) {
    const status = (error as { httpStatus?: number }).httpStatus;
    if (status === 401) throw new CodexAccountAuthorizationError();
    throw new CodexAccountCatalogError(status ? 'http' : 'transport', status);
  }
  const models = parseCodexAccountModels(data, 'backend');
  // Plan metadata only ranks models the authenticated catalog already admitted.
  const readPlan = (token?: string): unknown => {
    if (!token) return undefined;
    try {
      return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'))
        ?.['https://api.openai.com/auth']?.chatgpt_plan_type;
    } catch { return undefined; }
  };
  const plan = readPlan(tokens.access_token) ?? readPlan(tokens.id_token);
  await assertOwner(); signal.throwIfAborted();
  const defaultModel = accountModelDefault('codex', models, { plan, recommended: models[0]?.id });
  // Connection snapshots use the first model when no explicit selection was saved.
  const preferred = models.findIndex(model => model.id === defaultModel);
  if (defaultModel === 'gpt-6.3-astra' && preferred > 0) models.unshift(...models.splice(preferred, 1));
  return { provider: 'codex' as const, status: 'connected' as const,
    models: models.map(({ id, name }: { id: string; name: string }) => ({ id, name })),
    defaultModel };
}
