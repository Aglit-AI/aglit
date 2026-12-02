import type { DurableObjectNamespace } from '@cloudflare/workers-types';
import { createHash } from 'node:crypto';
import { listAccountSessions, type SessionAuthorityEnv } from './session-authority';
export type PasskeyEnv = { PASSKEY_STATE?: DurableObjectNamespace; ENVIRONMENT?: string };
export const accountPasskeyId = (email: string) => createHash('sha256').update(`aglit-passkeys:${email.trim().toLowerCase()}`).digest('hex');
export async function passkeyRequest(env: PasskeyEnv, accountId: string, path: string, body: unknown): Promise<Response> {
  if (!env.PASSKEY_STATE) throw new Error('Passkey authority is unavailable');
  if (!/^[a-f0-9]{64}$/.test(accountId)) throw new Error('Invalid passkey account');
  const response = await env.PASSKEY_STATE.get(env.PASSKEY_STATE.idFromName(accountId)).fetch(`https://passkeys.internal${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Aglit-Passkey-Account': accountId }, body: JSON.stringify(body),
  });
  return new Response(response.body as ReadableStream<Uint8Array> | null, { status: response.status, headers: Array.from(response.headers.entries()) });
}
type SessionProof = { sessionId: string; sessionGeneration?: string };
type OAuthRefreshBinding = {
  provider: string;
  refreshToken: string;
  nextRefreshToken?: string;
  verifiedIdentity?: boolean;
};
export type SessionActivity = {
  app?: 'Desktop' | 'Mobile' | 'Console/web' | 'CLI';
  platform?: string;
  deviceName?: string;
  approximateLocation?: string;
  ipAddress?: string;
};
export type SessionObservation = SessionActivity & { createdAt: string; expiresAt: string };
export type ObservedAccountSession = SessionObservation & { sessionId: string; lastActivityAt: string; current: boolean };
export type AccountPasskeyPolicy = {
  enabled: boolean;
  allowed: boolean;
  count: number;
  version: string;
  sessionValid?: boolean;
  sessionAllowed?: boolean;
};

export type AccountSessionEntry = SessionActivity & {
  sessionId: string; current: boolean; expiresAt: string; createdAt?: string; lastActivityAt?: string;
};

export async function listActiveAccountSessions(env: PasskeyEnv & SessionAuthorityEnv, email: string, session?: SessionProof) {
  const accountId = accountPasskeyId(email);
  const observations = async () => {
    const response = await passkeyRequest(env, accountId, session ? '/observed-sessions' : '/observed-sessions/team-admin',
      session ? { sessionId: session.sessionId, generation: session.sessionGeneration } : {});
    if (!response.ok) throw new Error('Account session inventory is unavailable');
    return (await response.json() as { sessions: ObservedAccountSession[] }).sessions;
  };
  const authority = env.SESSION_AUTHORITY;
  if (!authority) return observations();
  const [registered, observed] = await Promise.all([
    listAccountSessions(authority, accountId), observations().catch(() => []),
  ]);
  const details = new Map(observed.map(entry => [entry.sessionId, entry]));
  return registered.map(({ session_id, expires_at }): AccountSessionEntry => ({
    ...details.get(session_id),
    sessionId: session_id,
    current: session_id === session?.sessionId,
    expiresAt: new Date(expires_at).toISOString(),
  }));
}

export async function accountSessionCutoff(env: PasskeyEnv, email: string, session?: SessionProof) {
  const response = await passkeyRequest(env, accountPasskeyId(email), '/session-cutoff', {
    sessionId: session?.sessionId, generation: session?.sessionGeneration,
  });
  if (!response.ok) throw new Error('Account session policy is unavailable');
  const cutoff = await response.json() as { allowed: boolean; generation?: string };
  if (typeof cutoff.allowed !== 'boolean' || (cutoff.generation !== undefined && typeof cutoff.generation !== 'string'))
    throw new Error('Invalid account session cutoff');
  return cutoff;
}

export async function revokeOtherAccountSessions(env: PasskeyEnv, email: string, session: SessionProof): Promise<boolean> {
  const response = await passkeyRequest(env, accountPasskeyId(email), '/session-cutoff/revoke-others', {
    sessionId: session.sessionId, generation: session.sessionGeneration,
  });
  if (response.status === 401) return false;
  if (!response.ok) throw new Error('Account session revocation is unavailable');
  return true;
}

export async function updateAccountOAuthRefreshBinding(
  env: PasskeyEnv, email: string, session: (SessionProof & { expiresAt: string }) | undefined, binding: OAuthRefreshBinding,
  operation: 'issue' | 'refresh',
) {
  const digest = (token: string) => createHash('sha256').update(token).digest('hex');
  const response = await passkeyRequest(env, accountPasskeyId(email), '/session-oauth-refresh', {
    sessionId: session?.sessionId, generation: session?.sessionGeneration, expiresAt: session?.expiresAt, operation,
    provider: binding.provider, digest: digest(binding.refreshToken),
    nextDigest: binding.nextRefreshToken ? digest(binding.nextRefreshToken) : undefined,
    verifiedIdentity: binding.verifiedIdentity,
  });
  if (!response.ok) throw new Error('Account OAuth refresh authority is unavailable');
  return await response.json() as { allowed: boolean } & Partial<SessionProof>;
}

export async function accountPasskeyPolicy(env: PasskeyEnv, email: string, session?: SessionProof & { passkeyVersion?: string }, observation?: SessionObservation) {
  const response = await passkeyRequest(env, accountPasskeyId(email), '/policy', {
    sessionId: session?.sessionId, version: session?.passkeyVersion, generation: session?.sessionGeneration, observation,
  });
  if (!response.ok) throw new Error('Passkey policy is unavailable');
  const policy = await response.json() as AccountPasskeyPolicy;
  if ((policy.sessionValid !== undefined && typeof policy.sessionValid !== 'boolean') ||
      (policy.sessionAllowed !== undefined && typeof policy.sessionAllowed !== 'boolean'))
    throw new Error('Invalid account session policy');
  return policy;
}
