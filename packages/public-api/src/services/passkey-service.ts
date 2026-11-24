import type { DurableObjectNamespace } from '@cloudflare/workers-types';
import { createHash } from 'node:crypto';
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
export type AccountPasskeyPolicy = { enabled: boolean; allowed: boolean; count: number; version: string; sessionValid?: boolean };
export async function accountPasskeyPolicy(env: PasskeyEnv, email: string, session?: { sessionId: string; passkeyVersion?: string }) {
  const response = await passkeyRequest(env, accountPasskeyId(email), '/policy', {
    sessionId: session?.sessionId, version: session?.passkeyVersion,
  });
  if (!response.ok) throw new Error('Passkey policy is unavailable');
  const policy = await response.json() as AccountPasskeyPolicy;
  if (policy.sessionValid !== undefined && typeof policy.sessionValid !== 'boolean')
    throw new Error('Invalid account session policy');
  return policy;
}
