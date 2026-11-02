const MODEL_PROXY_TOKEN_PREFIX = 'aglit_model_proxy_v1';

type ModelProxyTokenPayload = {
  scope: 'model-proxy';
  email?: string;
  userId?: string;
  deviceId?: string;
  nonce: string;
};

/** Only the public model service is allowed to accept this delegated capability. */
export const isModelProxyAuthRoute = (method: string, pathname: string): boolean =>
  ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method.toUpperCase()) &&
  pathname.startsWith('/api/models/');

const encoder = new TextEncoder();

const base64UrlEncode = (input: string | ArrayBuffer): string => {
  const bytes = typeof input === 'string' ? encoder.encode(input) : new Uint8Array(input);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
};

const base64UrlDecode = (input: string): Uint8Array => {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
};

const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer => new Uint8Array(bytes).buffer;

const importHmacKey = async (secret: string): Promise<CryptoKey> =>
  crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
    'verify',
  ]);

const getSigningSecret = (secretMaterial?: string | null): string | null => {
  const trimmed = secretMaterial?.trim();
  return trimmed && trimmed.length >= 32 ? trimmed : null;
};

export const createModelProxyAuthToken = async (params: {
  secretMaterial?: string | null;
  email?: string | null;
  userId?: string | null;
  deviceId?: string | null;
}): Promise<string | null> => {
  const secret = getSigningSecret(params.secretMaterial);
  const email = params.email?.trim().toLowerCase() || null;
  const deviceId = params.deviceId?.trim() || null;
  if (!secret || (!email && !deviceId)) {
    return null;
  }

  const payload: ModelProxyTokenPayload = {
    scope: 'model-proxy',
    ...(email ? { email } : {}),
    ...(params.userId?.trim() ? { userId: params.userId.trim() } : {}),
    ...(deviceId ? { deviceId } : {}),
    nonce: crypto.randomUUID(),
  };
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const key = await importHmacKey(secret);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(encodedPayload));
  return `${MODEL_PROXY_TOKEN_PREFIX}.${encodedPayload}.${base64UrlEncode(signature)}`;
};

/** Delegate the authenticated viewer's model account, never the relay target's device authority. */
export const createAccountModelProxyAuthToken = async (params: {
  secretMaterial?: string | null;
  email?: string | null;
  userId?: string | null;
}): Promise<string | null> => {
  if (!params.email?.trim() || !params.userId?.trim()) return null;
  return createModelProxyAuthToken({
    secretMaterial: params.secretMaterial,
    email: params.email,
    userId: params.userId,
  });
};

export const verifyModelProxyAuthToken = async (
  token: string | null | undefined,
  secretMaterial?: string | null
): Promise<{ email?: string; userId?: string; deviceId?: string } | null> => {
  const secret = getSigningSecret(secretMaterial);
  const trimmed = token?.trim();
  if (!secret || !trimmed?.startsWith(`${MODEL_PROXY_TOKEN_PREFIX}.`)) {
    return null;
  }

  const parts = trimmed.split('.');
  if (parts.length !== 3) {
    return null;
  }

  const [, encodedPayload, encodedSignature] = parts;
  if (!encodedPayload || !encodedSignature) {
    return null;
  }

  let payload: ModelProxyTokenPayload;
  try {
    const key = await importHmacKey(secret);
    const valid = await crypto.subtle.verify(
      'HMAC',
      key,
      toArrayBuffer(base64UrlDecode(encodedSignature)),
      encoder.encode(encodedPayload)
    );
    if (!valid) return null;
    payload = JSON.parse(new TextDecoder().decode(base64UrlDecode(encodedPayload)));
  } catch {
    return null;
  }

  if (
    !payload ||
    payload.scope !== 'model-proxy' ||
    (payload.email !== undefined && typeof payload.email !== 'string') ||
    (payload.userId !== undefined && typeof payload.userId !== 'string') ||
    (payload.deviceId !== undefined && typeof payload.deviceId !== 'string') ||
    (!payload.email?.trim() && !payload.deviceId?.trim())
  ) {
    return null;
  }

  return {
    ...(payload.email ? { email: payload.email.trim().toLowerCase() } : {}),
    ...(payload.userId ? { userId: payload.userId } : {}),
    ...(payload.deviceId ? { deviceId: payload.deviceId } : {}),
  };
};

export const resolveModelProxyAuthenticatedIdentity = (identity: {
  email?: string | null;
  deviceId?: string | null;
}): { email?: string; deviceId?: string } | null => {
  const email = identity.email?.trim().toLowerCase();
  const deviceId = identity.deviceId?.trim().toLowerCase();
  return email || deviceId
    ? { ...(email ? { email } : {}), ...(deviceId ? { deviceId } : {}) }
    : null;
};
