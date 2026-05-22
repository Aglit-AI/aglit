import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { webcrypto } from 'node:crypto';

const subtle = webcrypto.subtle;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const BASE_URL = (process.env.AGLIT_LOCAL_REMOTE_BASE_URL || 'http://local-api.localhost:8788').replace(
  /\/$/,
  ''
);
const WORKSPACE_ID =
  process.env.AGLIT_LOCAL_WORKSPACE_ID || '5c380cb04542b8c3a1d56ae108cd7c7d';
const DEVICE_ID = process.env.AGLIT_LOCAL_DEVICE_ID || 'local';
const USER_EMAIL = (process.env.AGLIT_LOCAL_USER_EMAIL || 'allen@aglit.ai').toLowerCase();
const APP_DATA_DIR =
  process.env.AGLIT_LOCAL_USER_DATA_DIR ||
  path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI (Dev)');
const TWO_FACTOR_STATE_PATH = path.join(APP_DATA_DIR, 'security', 'remote-access.json');

const b64 = bytes => Buffer.from(bytes).toString('base64');
const fromB64 = value => new Uint8Array(Buffer.from(value, 'base64'));

const fetchJson = async (url, options = {}) => {
  const response = await fetch(url, options);
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { response, body, text };
};

const baseHeaders = extra => ({
  'x-aglit-user-email': USER_EMAIL,
  'x-aglit-device-id': DEVICE_ID,
  'x-aglit-workspace-id': WORKSPACE_ID,
  'x-requested-with': 'XMLHttpRequest',
  ...extra,
});

const readChallengeCode = challengeId => {
  const raw = fs.readFileSync(TWO_FACTOR_STATE_PATH, 'utf8');
  const parsed = JSON.parse(raw);
  const challenge = parsed?.twoFactorState?.challenges?.[challengeId];
  const code = typeof challenge?.code === 'string' ? challenge.code.trim() : '';
  if (!/^\d{6}$/.test(code)) {
    throw new Error(`No pending local two-factor code found for challenge ${challengeId}`);
  }
  return code;
};

const generateSigningKeyPair = async () => {
  const pair = await subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  return {
    algorithm: 'Ed25519',
    privateKey: pair.privateKey,
    publicKeyBase64: b64(new Uint8Array(await subtle.exportKey('spki', pair.publicKey))),
  };
};

const generateEncryptionKeyPair = async () => {
  const pair = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
    'deriveBits',
  ]);
  return {
    privateKey: pair.privateKey,
    publicKeyBase64: b64(new Uint8Array(await subtle.exportKey('spki', pair.publicKey))),
  };
};

const deriveAesKey = async (clientPrivateKey, serverPublicKeyBase64) => {
  const serverPublicKey = await subtle.importKey(
    'spki',
    fromB64(serverPublicKeyBase64),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );
  const sharedSecret = await subtle.deriveBits(
    { name: 'ECDH', public: serverPublicKey },
    clientPrivateKey,
    256
  );
  const hashed = await subtle.digest('SHA-256', sharedSecret);
  return subtle.importKey('raw', hashed, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
};

const signHeaders = async (privateKey, body = {}) => {
  const nonce = webcrypto.randomUUID();
  const payload = textEncoder.encode(JSON.stringify(body) + nonce);
  const signature = await subtle.sign({ name: 'Ed25519' }, privateKey, payload);
  return {
    'x-aglit-request-nonce': nonce,
    'x-aglit-request-signature': b64(new Uint8Array(signature)),
  };
};

const decryptEnvelope = async (aesKey, envelope) => {
  if (!envelope?._aglitEncrypted) {
    return envelope;
  }
  const plaintext = await subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: fromB64(envelope.nonce),
    },
    aesKey,
    fromB64(envelope.ciphertext)
  );
  return JSON.parse(textDecoder.decode(plaintext));
};

const createRemoteSession = async label => {
  const authUrl = `${BASE_URL}/remote-access/api/auth?workspaceId=${encodeURIComponent(
    WORKSPACE_ID
  )}&deviceId=${encodeURIComponent(DEVICE_ID)}`;
  const clientInstanceId = `local-e2e-${label}-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2)}`;

  const challengeResult = await fetchJson(authUrl, {
    method: 'GET',
    headers: baseHeaders({
      'x-aglit-client-instance': clientInstanceId,
      'x-aglit-device-label': `Local E2E ${label}`,
    }),
  });
  const challenge = challengeResult.body?.challenge;
  if (!challengeResult.response.ok || !challenge?.challengeId) {
    throw new Error(
      `Failed to create challenge for ${label}: ${challengeResult.response.status} ${challengeResult.text.slice(
        0,
        300
      )}`
    );
  }

  const signing = await generateSigningKeyPair();
  const encryption = await generateEncryptionKeyPair();
  const code = readChallengeCode(challenge.challengeId);
  const verifyResult = await fetchJson(authUrl, {
    method: 'POST',
    headers: baseHeaders({
      'content-type': 'application/json',
      'x-aglit-client-instance': clientInstanceId,
      'x-aglit-device-label': `Local E2E ${label}`,
    }),
    body: JSON.stringify({
      challengeId: challenge.challengeId,
      code,
      deviceLabel: `Local E2E ${label}`,
      clientInstanceId,
      signingPublicKey: signing.publicKeyBase64,
      signingKeyAlgorithm: signing.algorithm,
      encryptionPublicKey: encryption.publicKeyBase64,
      encryptionKeyAlgorithm: 'ECDH-P256',
      workspaceId: WORKSPACE_ID,
      deviceId: DEVICE_ID,
    }),
  });

  if (!verifyResult.response.ok || verifyResult.body?.authenticated !== true) {
    throw new Error(
      `Failed to verify challenge for ${label}: ${verifyResult.response.status} ${verifyResult.text.slice(
        0,
        300
      )}`
    );
  }

  const sessionToken = verifyResult.body?.sessionToken;
  const serverEncryptionPublicKey = verifyResult.body?.serverEncryptionPublicKey;
  if (!sessionToken || !serverEncryptionPublicKey) {
    throw new Error(`Auth response for ${label} was missing session token or server key`);
  }

  const aesKey = await deriveAesKey(encryption.privateKey, serverEncryptionPublicKey);
  return {
    label,
    clientInstanceId,
    sessionToken,
    sessionId: verifyResult.body?.sessionId ?? verifyResult.body?.remoteSessionId ?? null,
    signing,
    aesKey,
  };
};

const getAgentsWithSession = async ({ selectedSession, staleToken }) => {
  const bodyToSign = {};
  const signing = await signHeaders(selectedSession.signing.privateKey, bodyToSign);
  const url = `${BASE_URL}/remote-access/api/agents?workspaceId=${encodeURIComponent(
    WORKSPACE_ID
  )}&deviceId=${encodeURIComponent(DEVICE_ID)}`;
  const result = await fetchJson(url, {
    method: 'GET',
    headers: baseHeaders({
      'x-aglit-client-instance': selectedSession.clientInstanceId,
      'x-aglit-remote-session': staleToken ?? selectedSession.sessionToken,
      ...signing,
    }),
  });
  let decrypted = null;
  let decryptError = null;
  try {
    decrypted = await decryptEnvelope(selectedSession.aesKey, result.body);
  } catch (error) {
    decryptError = error instanceof Error ? error.message : String(error);
  }
  return {
    status: result.response.status,
    encrypted: result.body?._aglitEncrypted === true,
    decrypted,
    decryptError,
    bodyPreview: typeof result.body === 'string' ? result.body.slice(0, 300) : null,
  };
};

const main = async () => {
  const sessionA = await createRemoteSession('A');
  const sessionB = await createRemoteSession('B');

  const baseline = await getAgentsWithSession({ selectedSession: sessionB });
  const staleTokenFreshSignature = await getAgentsWithSession({
    selectedSession: sessionB,
    staleToken: sessionA.sessionToken,
  });

  const result = {
    ok:
      baseline.status === 200 &&
      baseline.decrypted?.success === true &&
      staleTokenFreshSignature.status === 200 &&
      staleTokenFreshSignature.decrypted?.success === true &&
      !staleTokenFreshSignature.decryptError,
    baseUrl: BASE_URL,
    workspaceId: WORKSPACE_ID,
    deviceId: DEVICE_ID,
    sessions: {
      a: { sessionIdPrefix: sessionA.sessionId ? String(sessionA.sessionId).slice(0, 8) : null },
      b: { sessionIdPrefix: sessionB.sessionId ? String(sessionB.sessionId).slice(0, 8) : null },
    },
    baseline: {
      status: baseline.status,
      encrypted: baseline.encrypted,
      success: baseline.decrypted?.success === true,
      agentCount: Array.isArray(baseline.decrypted?.agents) ? baseline.decrypted.agents.length : null,
      decryptError: baseline.decryptError,
    },
    staleTokenFreshSignature: {
      status: staleTokenFreshSignature.status,
      encrypted: staleTokenFreshSignature.encrypted,
      success: staleTokenFreshSignature.decrypted?.success === true,
      agentCount: Array.isArray(staleTokenFreshSignature.decrypted?.agents)
        ? staleTokenFreshSignature.decrypted.agents.length
        : null,
      decryptError: staleTokenFreshSignature.decryptError,
      bodyPreview: staleTokenFreshSignature.bodyPreview,
    },
  };

  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) {
    process.exitCode = 1;
  }
};

await main();
