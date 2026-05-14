export const REMOTE_SESSION_SETUP_REASONS = new Set([
  'challenge_required',
  'signing_key_missing',
  'signature_required',
  'invalid_session',
  'missing_session',
  'no_encryption_key',
  'encryption_required',
  'client_key_mismatch',
  'e2e_decrypt_failed',
]);

export const REMOTE_SESSION_AUTH_REQUIRED_EVENT = 'remoteSessionAuthRequired';

export type RemoteSessionAuthRequiredReason =
  | 'challenge_required'
  | 'signing_key_missing'
  | 'signature_required'
  | 'invalid_session'
  | 'missing_session'
  | 'no_encryption_key'
  | 'encryption_required'
  | 'client_key_mismatch'
  | 'e2e_decrypt_failed';

export type RemoteSessionErrorShape = Error & {
  status: number;
  code: string;
  body?: { reason: string };
};

export type RemoteSessionHeaderBuildOptions = {
  headers?: Record<string, string>;
  bearerToken?: string | null;
  remoteSessionToken?: string | null;
  signingHeaders?: Record<string, string> | null;
  payload?: unknown;
};

type EncryptedPayloadHint = {
  _aglitEncrypted?: boolean;
};

const isEncryptedPayloadHint = (value: unknown): value is EncryptedPayloadHint =>
  typeof value === 'object' && value !== null;

export const hasHeader = (headers: Record<string, string>, name: string): boolean => {
  const target = name.toLowerCase();
  return Object.keys(headers).some(headerName => headerName.toLowerCase() === target);
};

export const appendQueryParamIfMissing = (
  path: string,
  key: string,
  value: string | null | undefined,
  options?: { pathPrefix?: string }
): string => {
  const trimmedValue = typeof value === 'string' ? value.trim() : '';
  if (!trimmedValue || !path) {
    return path;
  }
  if (options?.pathPrefix && !path.startsWith(options.pathPrefix)) {
    return path;
  }
  if (new RegExp(`(?:[?&])${key}=`).test(path)) {
    return path;
  }
  const separator = path.includes('?') ? '&' : '?';
  return `${path}${separator}${encodeURIComponent(key)}=${encodeURIComponent(trimmedValue)}`;
};

export const buildRemoteSessionHeaders = (
  options: RemoteSessionHeaderBuildOptions
): Record<string, string> => {
  const headers: Record<string, string> = {
    ...(options.headers ?? {}),
  };

  const trimmedRemoteSessionToken =
    typeof options.remoteSessionToken === 'string' ? options.remoteSessionToken.trim() : '';
  if (trimmedRemoteSessionToken && !hasHeader(headers, 'x-aglit-remote-session')) {
    headers['X-Aglit-Remote-Session'] = trimmedRemoteSessionToken;
  }

  const trimmedBearerToken =
    typeof options.bearerToken === 'string' ? options.bearerToken.trim() : '';
  if (trimmedBearerToken && !hasHeader(headers, 'authorization')) {
    const normalizedBearerToken = trimmedBearerToken.startsWith('Bearer ')
      ? trimmedBearerToken
      : `Bearer ${trimmedBearerToken}`;
    headers.Authorization = normalizedBearerToken;
    if (!hasHeader(headers, 'x-aglit-authorization')) {
      headers['X-Aglit-Authorization'] = normalizedBearerToken;
    }
  }

  const signingHeaders = options.signingHeaders ?? null;
  if (signingHeaders) {
    for (const [key, value] of Object.entries(signingHeaders)) {
      if (typeof value === 'string' && value.trim().length > 0 && !hasHeader(headers, key)) {
        headers[key] = value;
      }
    }
  }

  if (isEncryptedPayloadHint(options.payload) && options.payload._aglitEncrypted === true) {
    headers['X-Aglit-Encrypted'] = '1';
  }

  return headers;
};

export const buildRemoteSessionSetupError = (
  message: string,
  code = 'no_encryption_key',
  status = 401
): RemoteSessionErrorShape => {
  const error = new Error(message) as RemoteSessionErrorShape;
  error.status = status;
  error.code = code;
  error.body = { reason: code };
  return error;
};

export const dispatchRemoteSessionAuthRequired = (params: {
  source: string;
  reason: RemoteSessionAuthRequiredReason;
  eventTarget?: EventTarget | null;
}): void => {
  const target =
    params.eventTarget ??
    (typeof window !== 'undefined' ? (window as unknown as EventTarget) : null);
  if (!target || typeof target.dispatchEvent !== 'function') {
    return;
  }
  target.dispatchEvent(
    new CustomEvent(REMOTE_SESSION_AUTH_REQUIRED_EVENT, {
      detail: {
        source: params.source,
        reason: params.reason,
      },
    })
  );
};

export const withRemoteSessionEncryption = async <TInput, TOutput>(params: {
  payload: TInput;
  encrypt: (payload: TInput) => Promise<TOutput> | TOutput;
  source: string;
  reason?: RemoteSessionAuthRequiredReason;
  message?: string;
  eventTarget?: EventTarget | null;
}): Promise<TOutput> => {
  try {
    return await params.encrypt(params.payload);
  } catch {
    const reason = params.reason ?? 'no_encryption_key';
    dispatchRemoteSessionAuthRequired({
      source: params.source,
      reason,
      eventTarget: params.eventTarget,
    });
    throw buildRemoteSessionSetupError(
      params.message ?? 'Encryption key missing for this device. Complete 2FA to continue.',
      reason
    );
  }
};

export const withRemoteSessionEncryptionSync = <TInput, TOutput>(params: {
  payload: TInput;
  encrypt: (payload: TInput) => TOutput;
  source: string;
  reason?: RemoteSessionAuthRequiredReason;
  message?: string;
  eventTarget?: EventTarget | null;
}): TOutput => {
  try {
    return params.encrypt(params.payload);
  } catch {
    const reason = params.reason ?? 'no_encryption_key';
    dispatchRemoteSessionAuthRequired({
      source: params.source,
      reason,
      eventTarget: params.eventTarget,
    });
    throw buildRemoteSessionSetupError(
      params.message ?? 'Encryption key missing for this device. Complete 2FA to continue.',
      reason
    );
  }
};

export const withRemoteSessionDecryption = async <TEnvelope, TOutput>(params: {
  payload: TEnvelope;
  decrypt: (payload: TEnvelope) => Promise<TOutput> | TOutput;
  source: string;
  reason?: RemoteSessionAuthRequiredReason;
  message?: string;
  eventTarget?: EventTarget | null;
}): Promise<TOutput> => {
  try {
    return await params.decrypt(params.payload);
  } catch {
    const reason = params.reason ?? 'no_encryption_key';
    dispatchRemoteSessionAuthRequired({
      source: params.source,
      reason,
      eventTarget: params.eventTarget,
    });
    throw buildRemoteSessionSetupError(
      params.message ?? 'Encryption key missing for this device. Complete 2FA to continue.',
      reason
    );
  }
};

export const withRemoteSessionDecryptionSync = <TEnvelope, TOutput>(params: {
  payload: TEnvelope;
  decrypt: (payload: TEnvelope) => TOutput;
  source: string;
  reason?: RemoteSessionAuthRequiredReason;
  message?: string;
  eventTarget?: EventTarget | null;
}): TOutput => {
  try {
    return params.decrypt(params.payload);
  } catch {
    const reason = params.reason ?? 'no_encryption_key';
    dispatchRemoteSessionAuthRequired({
      source: params.source,
      reason,
      eventTarget: params.eventTarget,
    });
    throw buildRemoteSessionSetupError(
      params.message ?? 'Encryption key missing for this device. Complete 2FA to continue.',
      reason
    );
  }
};

export const isRemoteSessionSetupRequiredReason = (reason: unknown): boolean =>
  typeof reason === 'string' && REMOTE_SESSION_SETUP_REASONS.has(reason);

export const isRemoteSessionSetupRequiredError = (error: unknown): boolean => {
  const reason =
    (error as any)?.code ||
    (error as any)?.body?.reason ||
    (error as any)?.body?.error ||
    (error as any)?.body?.message;
  if (isRemoteSessionSetupRequiredReason(reason)) {
    return true;
  }
  return (error as any)?.status === 401;
};
