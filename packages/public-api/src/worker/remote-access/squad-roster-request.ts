import { createHash, createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto';
import type { ComputerIdentityEnv } from '../computer-identity';
import { readCurrentSquadParticipantEmails } from '../team-access-state';
import { verifyThirdPartyDeviceRequest } from '../third-party-api/device-signature-auth';
import type { SignedSquadCreationScope } from './squad-creation-proof';

const lookupPath = /^\/remote-access\/api\/chats\/([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})\/squad-participants$/;
const maxBodyBytes = 4096;

const response = (body: object, status = 200) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });

async function readScopeBytes(request: Request): Promise<Uint8Array | undefined> {
  if (!request.body || Number(request.headers.get('content-length')) > maxBodyBytes) return;
  const reader = request.body.getReader();
  const bytes = new Uint8Array(maxBodyBytes);
  let offset = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return bytes.subarray(0, offset);
      if (offset + chunk.value.byteLength > bytes.byteLength) {
        await reader.cancel();
        return;
      }
      bytes.set(chunk.value, offset);
      offset += chunk.value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
}

export function squadWorkerPublicKey(material?: string): KeyObject {
  const key = material?.trim();
  if (!key) throw new Error('Missing worker identity');
  const privateKey = createPrivateKey(key.includes('BEGIN PRIVATE KEY') ? key : {
    key: Buffer.from(key, 'base64'), format: 'der', type: 'pkcs8',
  });
  return createPublicKey(privateKey);
}

export function parseScope(bytes: Uint8Array, sessionId: string, deviceId: string): SignedSquadCreationScope | undefined {
  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    const { companyId, teamId, ownerUserId, ownerEmail, proof } = value as Record<string, unknown>;
    if (typeof companyId !== 'string' || !companyId || typeof teamId !== 'string' || !teamId ||
        typeof ownerUserId !== 'string' || !ownerUserId || typeof ownerEmail !== 'string' || !ownerEmail ||
        typeof proof !== 'string' || !/^[A-Za-z0-9_-]{342,1024}$/.test(proof) ||
        !('sessionId' in value) || value.sessionId !== sessionId || !('deviceId' in value) || value.deviceId !== deviceId) return;
    return { companyId, teamId, ownerUserId, ownerEmail, proof, sessionId, deviceId };
  } catch {
    return;
  }
}

export async function handleSignedSquadRosterRequest(
  request: Request,
  env: ComputerIdentityEnv,
  trustedWorkerKey: KeyObject,
): Promise<Response> {
  const url = new URL(request.url);
  const match = lookupPath.exec(url.pathname);
  if (!match || request.method !== 'POST' || url.search || request.headers.has('content-encoding')) {
    return response({ error: 'invalid_squad_roster_request' }, 400);
  }
  if (!request.headers.has('x-aglit-request-signature')) return response({ error: 'device_signature_required' }, 401);
  try {
    const bytes = await readScopeBytes(request);
    if (!bytes) return response({ error: 'invalid_squad_roster_body' }, 400);
    const signer = await verifyThirdPartyDeviceRequest({
      request, env, expectedPath: url.pathname, bodySha256: createHash('sha256').update(bytes).digest('hex'),
    });
    if (!signer.ok || !signer.publicKeyFingerprint) return response({ error: 'device_signature_required' }, 401);
    const sessionId = match[1];
    const scope = parseScope(bytes, sessionId, signer.deviceId);
    if (!scope) return response({ error: 'invalid_squad_roster_scope' }, 403);
    const participantEmails = await readCurrentSquadParticipantEmails(env, {
      deviceId: signer.deviceId, sessionId, verifiedSignerFingerprint: signer.publicKeyFingerprint,
    }, scope, trustedWorkerKey);
    return response({ participantEmails });
  } catch {
    return response({ error: 'squad_roster_unavailable' }, 503);
  }
}
