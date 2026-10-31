import { RuntimeApi, RuntimeApiEndpoint, RUNTIME_API_ROUTE_DEFS } from '@aglit-ai/types';
import { rawApiCall } from '../../api/desktop-api';

export type LocalModelAccountMetadata =
  | { status: 'available'; owner: { id: string; email: string }; accounts: RuntimeApi.LocalModelAccountReference[] }
  | { status: 'unavailable'; accounts: [] };

const unavailable: LocalModelAccountMetadata = { status: 'unavailable', accounts: [] };
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAccount(value: unknown): value is RuntimeApi.LocalModelAccountReference {
  return (
    isRecord(value) &&
    Object.keys(value).length === 4 &&
    typeof value.id === 'string' &&
    uuidPattern.test(value.id) &&
    (value.provider === 'codex' || value.provider === 'grok') &&
    typeof value.label === 'string' && value.label.trim().length > 0 && value.label.length <= 100 &&
    Array.isArray(value.models) &&
    value.models.every(model => typeof model === 'string' && model.length > 0)
  );
}

export async function readLocalModelAccountMetadata(
  baseUrl: string,
  expectedOwnerEmail: string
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
    const payload: unknown = await rawApiCall({
      method: 'GET',
      path: RUNTIME_API_ROUTE_DEFS[RuntimeApiEndpoint.LIST_LOCAL_MODEL_ACCOUNTS].openApiPath,
    });
    if (
      !isRecord(payload) ||
      Object.keys(payload).sort().join(',') !== 'accounts,owner' ||
      !isRecord(payload.owner) || Object.keys(payload.owner).sort().join(',') !== 'email,id' ||
      typeof payload.owner.id !== 'string' || !payload.owner.id.trim() ||
      typeof payload.owner.email !== 'string' || !expectedOwnerEmail?.trim() ||
      payload.owner.email.toLowerCase() !== expectedOwnerEmail.toLowerCase() ||
      !Array.isArray(payload.accounts) ||
      !payload.accounts.every(isAccount) ||
      new Set(payload.accounts.map(account => account.id)).size !== payload.accounts.length
    ) {
      return unavailable;
    }
    return { status: 'available', owner: { id: payload.owner.id, email: payload.owner.email }, accounts: payload.accounts };
  } catch {
    return unavailable;
  }
}
