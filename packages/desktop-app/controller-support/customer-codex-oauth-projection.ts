import schema from '../../host-setup-shared/src/contracts/customer-codex-oauth-credential.schema.json';
import { parseFactoryJson, validateCustomerMacFactorySourceValue } from './customer-mac-factory-contract';

/** Native owner-checked callers retain the library envelope for refresh and
 * receive a separate guest/model credential. This pure projection neither
 * verifies provider tokens nor grants access. Callers must zero both buffers. */
export function projectCustomerCodexOAuthCredential(envelope: Buffer): Buffer {
  try {
    if (!Buffer.isBuffer(envelope) || !envelope.length || envelope.length > 65536)
      throw new Error();
    const value = parseFactoryJson(new TextDecoder('utf-8', { fatal: true }).decode(envelope));
    validateCustomerMacFactorySourceValue(value, schema);
    const auth = (value as { auth: Record<string, string> }).auth;
    const lastRefresh = auth.last_refresh;
    if (lastRefresh && (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(lastRefresh) ||
        !Number.isFinite(Date.parse(lastRefresh)))) throw new Error();
    return Buffer.from(JSON.stringify({ auth_mode: 'chatgpt', tokens: {
      id_token: auth.id_token, access_token: auth.access_token,
      refresh_token: auth.refresh_token, account_id: auth.account_id,
    }, ...(lastRefresh ? { last_refresh: lastRefresh } : {}) }));
  } catch {
    // Never include rejected credential contents or parser errors.
    throw new Error('Supported protected Codex OAuth credential required');
  }
}
