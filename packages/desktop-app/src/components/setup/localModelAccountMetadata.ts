import { RuntimeApi, RuntimeApiEndpoint, requestRuntimeApi } from '@aglit-ai/types';

export type LocalModelAccountMetadata =
  | { status: 'available'; accounts: RuntimeApi.LocalModelAccountReference[] }
  | { status: 'unavailable'; accounts: [] };

const unavailable: LocalModelAccountMetadata = { status: 'unavailable', accounts: [] };
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAccount(value: unknown): value is RuntimeApi.LocalModelAccountReference {
  return (
    isRecord(value) &&
    Object.keys(value).length === 3 &&
    typeof value.id === 'string' &&
    uuidPattern.test(value.id) &&
    (value.provider === 'codex' || value.provider === 'grok') &&
    Array.isArray(value.models) &&
    value.models.every(model => typeof model === 'string' && model.length > 0)
  );
}

export async function readLocalModelAccountMetadata(
  baseUrl: string
): Promise<LocalModelAccountMetadata> {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return unavailable;
  }
  if (
    url.protocol !== 'http:' ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    return unavailable;
  }

  try {
    const response = await requestRuntimeApi({
      baseUrl: url.origin,
      context: 'base',
      endpoint: RuntimeApiEndpoint.LIST_LOCAL_MODEL_ACCOUNTS,
      params: {},
    });
    if (!response.ok) return unavailable;

    const payload: unknown = await response.json();
    if (
      !isRecord(payload) ||
      Object.keys(payload).length !== 1 ||
      !Array.isArray(payload.accounts) ||
      !payload.accounts.every(isAccount) ||
      new Set(payload.accounts.map(account => account.id)).size !== payload.accounts.length
    ) {
      return unavailable;
    }
    return { status: 'available', accounts: payload.accounts };
  } catch {
    return unavailable;
  }
}
