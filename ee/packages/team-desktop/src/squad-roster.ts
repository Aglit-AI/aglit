// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
import { createHash } from 'node:crypto';
import { createManagedDeviceRequestHeaders, readManagedDeviceIdentity } from '@aglit-ai/crypto/managed-device-request';
import { readStoredSquadCreationScope } from '../../../../packages/desktop-app/api/src/edition/host';
import { getAppBaseUrl } from '../../../../packages/desktop-app/api/src/config/remote-config';

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Coalesce concurrent subscribers, without caching a grant for later events.
const pending = new Map<string, Promise<string[] | undefined>>();

export async function loadCurrentSquadRoster(input: {
  sessionId: string;
  sessionConfig: Record<string, unknown> | null | undefined;
  userDataPath: string;
}): Promise<string[] | undefined> {
  const scope = readStoredSquadCreationScope(input.sessionConfig, input.sessionId);
  if (!scope) return;
  try {
    const endpoint = new URL('/remote-access/api/chats/' + encodeURIComponent(input.sessionId) + '/squad-participants', getAppBaseUrl());
    const body = JSON.stringify(scope);
    const key = JSON.stringify([input.userDataPath, endpoint.origin, body]);
    let lookup = pending.get(key);
    if (!lookup) {
      lookup = fetchRoster(endpoint, input.userDataPath, scope.deviceId, body).finally(() => pending.delete(key));
      pending.set(key, lookup);
    }
    return await lookup;
  } catch {
    return;
  }
}

async function fetchRoster(endpoint: URL, userDataPath: string, deviceId: string, body: string) {
  try {
    const { privateKey } = readManagedDeviceIdentity(userDataPath, deviceId);
    const result = await fetch(endpoint, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(5_000),
      headers: {
        'Content-Type': 'application/json',
        ...createManagedDeviceRequestHeaders({
          method: 'POST', signedPath: endpoint.pathname, deviceId,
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
