import { createHash } from 'node:crypto';
import { createManagedDeviceRequestHeaders, readManagedDeviceIdentity } from '@aglit-ai/crypto/managed-device-request';
import { readStoredSquadCreationScope } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { getAppBaseUrl } from '../../config/remote-config';

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function loadCurrentSquadRoster(input: {
  endpoint: URL;
  sessionId: string;
  sessionConfig: Record<string, unknown> | null | undefined;
  userDataPath: string;
}): Promise<string[] | undefined> {
  const scope = readStoredSquadCreationScope(input.sessionConfig, input.sessionId);
  if (!scope) return;
  const { endpoint } = input;
  try {
    if (endpoint.origin !== new URL(getAppBaseUrl()).origin || endpoint.username || endpoint.password ||
        endpoint.search || endpoint.hash) return;
    const body = JSON.stringify(scope);
    const { privateKey } = readManagedDeviceIdentity(input.userDataPath, scope.deviceId);
    const result = await fetch(endpoint, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(5_000),
      headers: {
        'Content-Type': 'application/json',
        ...createManagedDeviceRequestHeaders({
          method: 'POST', signedPath: endpoint.pathname, deviceId: scope.deviceId,
          privateKey, bodySha256: createHash('sha256').update(body).digest('hex'),
        }),
      },
      body,
    });
    if (!result.ok) return;
    const data = await result.json() as { participantEmails?: unknown } | null;
    const emails = data?.participantEmails;
    if (!Array.isArray(emails) || !emails.every(email => typeof email === 'string' && emailPattern.test(email))) return;
    return [...new Set(emails.map((email: string) => email.toLowerCase()))];
  } catch {
    return;
  }
}
