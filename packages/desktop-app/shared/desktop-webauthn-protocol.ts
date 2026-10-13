/** Private, ordered WebRTC channel; never send these messages on a broadcast bus. */
export const WEB_AUTHN_CHANNEL_LABEL = 'aglit-webauthn-v1';
export const MAX_WEB_AUTHN_MESSAGE_BYTES = 256 * 1024;

export type WebAuthnError = { name: string; message: string };

export type WebAuthnViewerMessage =
  | { type: 'enable'; isUvpaa: boolean }
  | { type: 'heartbeat' | 'disable' }
  | { type: 'result'; requestId: number; responseJson: string; error?: never }
  | { type: 'result'; requestId: number; error: WebAuthnError; responseJson?: never };

export type WebAuthnHostMessage =
  | { type: 'status'; state: 'ready' | 'error'; message?: string }
  | {
      type: 'request';
      requestId: number;
      operation: 'create' | 'get';
      requestDetailsJson: string;
    }
  | { type: 'cancel'; requestId: number };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const hasOnly = (value: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(value).every(key => keys.includes(key));

const isRequestId = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

const isString = (value: unknown, maxLength: number, allowEmpty = false): value is string =>
  typeof value === 'string' && (allowEmpty || value.length > 0) && value.length <= maxLength;

const readMessage = (input: unknown): Record<string, unknown> | null => {
  try {
    const serialized = typeof input === 'string' ? input : JSON.stringify(input);
    if (
      typeof serialized !== 'string' ||
      serialized.length > MAX_WEB_AUTHN_MESSAGE_BYTES ||
      new TextEncoder().encode(serialized).byteLength > MAX_WEB_AUTHN_MESSAGE_BYTES
    ) {
      return null;
    }
    const value: unknown = typeof input === 'string' ? JSON.parse(serialized) : input;
    if (!isRecord(value)) return null;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null ? value : null;
  } catch {
    return null;
  }
};

export const parseWebAuthnViewerMessage = (input: unknown): WebAuthnViewerMessage | null => {
  const value = readMessage(input);
  if (!value) return null;
  if (value.type === 'enable') {
    return hasOnly(value, ['type', 'isUvpaa']) && typeof value.isUvpaa === 'boolean'
      ? { type: 'enable', isUvpaa: value.isUvpaa }
      : null;
  }
  if (value.type === 'heartbeat' || value.type === 'disable') {
    return hasOnly(value, ['type']) ? { type: value.type } : null;
  }
  if (
    value.type !== 'result' ||
    !isRequestId(value.requestId) ||
    !hasOnly(value, ['type', 'requestId', 'responseJson', 'error'])
  ) {
    return null;
  }
  if (
    isString(value.responseJson, MAX_WEB_AUTHN_MESSAGE_BYTES) &&
    !Object.prototype.hasOwnProperty.call(value, 'error')
  ) {
    return { type: 'result', requestId: value.requestId, responseJson: value.responseJson };
  }
  const error = value.error;
  if (
    Object.prototype.hasOwnProperty.call(value, 'responseJson') ||
    !isRecord(error) ||
    !hasOnly(error, ['name', 'message']) ||
    !isString(error.name, 128) ||
    !isString(error.message, 1024, true)
  ) {
    return null;
  }
  return { type: 'result', requestId: value.requestId, error: { name: error.name, message: error.message } };
};

export const parseWebAuthnHostMessage = (input: unknown): WebAuthnHostMessage | null => {
  const value = readMessage(input);
  if (!value) return null;
  if (
    value.type === 'status' &&
    hasOnly(value, ['type', 'state', 'message']) &&
    (value.state === 'ready' || value.state === 'error') &&
    (!Object.prototype.hasOwnProperty.call(value, 'message') || isString(value.message, 1024, true))
  ) {
    return {
      type: 'status',
      state: value.state,
      ...(typeof value.message === 'string' ? { message: value.message } : {}),
    };
  }
  if (!isRequestId(value.requestId)) return null;
  if (value.type === 'cancel' && hasOnly(value, ['type', 'requestId'])) {
    return { type: 'cancel', requestId: value.requestId };
  }
  if (
    value.type === 'request' &&
    hasOnly(value, ['type', 'requestId', 'operation', 'requestDetailsJson']) &&
    (value.operation === 'create' || value.operation === 'get') &&
    isString(value.requestDetailsJson, MAX_WEB_AUTHN_MESSAGE_BYTES)
  ) {
    return {
      type: 'request',
      requestId: value.requestId,
      operation: value.operation,
      requestDetailsJson: value.requestDetailsJson,
    };
  }
  return null;
};
