import { isRemoteSessionSetupRequiredReason } from '@aglit-ai/public-api-client';

type PrepareRemoteSessionRequest = (
  body: unknown,
  options?: { encrypt?: boolean; remoteSessionToken?: string | null }
) => { headers: Record<string, string>; jsonBody: unknown };

type ParseRemoteJsonResponse = <T>(response: Response) => Promise<T>;

type RuntimeRequestOptions = {
  method?: string;
  body?: unknown;
  encrypt?: boolean;
  remoteSessionToken?: string | null;
  signal?: AbortSignal;
  credentials?: RequestCredentials;
  extraHeaders?: Record<string, string>;
};

type CreateMobileRemoteRuntimeRequesterOptions = {
  client: { url: (...args: any[]) => string; urlFromInput?: (...args: any[]) => string };
  prepareRemoteSessionRequest: PrepareRemoteSessionRequest;
  parseRemoteJsonResponse: ParseRemoteJsonResponse;
  refreshAccessTokenSafely: () => Promise<void>;
  repairRemoteSessionAuth?: (reason?: string) => Promise<boolean>;
};

const normalizeRemoteAuthRepairReason = (value: unknown): string | null => {
  const reason = typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
  return reason && isRemoteSessionSetupRequiredReason(reason) ? reason : null;
};

const readReasonFromPayload = (payload: unknown): string | null => {
  if (!payload || typeof payload !== 'object') {
    return null;
  }
  const record = payload as Record<string, unknown>;
  const value =
    record.reason ??
    record.code ??
    record.error ??
    record.message;
  return normalizeRemoteAuthRepairReason(value);
};

const readResponseReason = async (
  response: Response,
  parseRemoteJsonResponse: ParseRemoteJsonResponse
): Promise<string | null> => {
  try {
    const payload = await parseRemoteJsonResponse<Record<string, unknown> | null>(response.clone());
    const parsedReason = readReasonFromPayload(payload);
    if (parsedReason) {
      return parsedReason;
    }
  } catch (error) {
    const code =
      error && typeof error === 'object' && 'code' in error
        ? String((error as { code?: unknown }).code ?? '').trim()
        : '';
    if (normalizeRemoteAuthRepairReason(code)) {
      return code;
    }
    // Fall back to raw JSON below.
  }

  try {
    const payload = (await response.clone().json()) as Record<string, unknown> | null;
    const parsedReason = readReasonFromPayload(payload);
    if (parsedReason) {
      return parsedReason;
    }
  } catch {
    // Fall through.
  }
  return null;
};

const readRemoteAuthRepairReasonFromError = (error: unknown): string | null => {
  if (!error || typeof error !== 'object') {
    return null;
  }
  const record = error as {
    body?: { reason?: unknown; code?: unknown };
    code?: unknown;
    reason?: unknown;
    message?: unknown;
  };
  const explicitReason =
    normalizeRemoteAuthRepairReason(record.code) ??
    normalizeRemoteAuthRepairReason(record.reason) ??
    normalizeRemoteAuthRepairReason(record.body?.reason) ??
    normalizeRemoteAuthRepairReason(record.body?.code);
  if (explicitReason) {
    return explicitReason;
  }
  const message = typeof record.message === 'string' ? record.message.toLowerCase() : '';
  if (
    message.includes('encryption key missing') ||
    message.includes('missing authenticated key material') ||
    message.includes('remote session bootstrap')
  ) {
    return 'no_encryption_key';
  }
  if (message.includes('signing key')) {
    return 'no_signing_key';
  }
  return null;
};

const isSafeMethod = (method: string): boolean => {
  const normalized = method.toUpperCase();
  return normalized === 'GET' || normalized === 'HEAD' || normalized === 'OPTIONS';
};

export const createMobileRemoteRuntimeRequester = ({
  client,
  prepareRemoteSessionRequest,
  parseRemoteJsonResponse,
  refreshAccessTokenSafely,
  repairRemoteSessionAuth,
}: CreateMobileRemoteRuntimeRequesterOptions) => {
  const request = async (
    url: string,
    options: RuntimeRequestOptions = {}
  ): Promise<Response> => {
    const method = (options.method ?? 'GET').toUpperCase();
    const payload = options.body ?? {};
    const execute = async (allowPrepareRepair = true): Promise<Response> => {
      let prepared: { headers: Record<string, string>; jsonBody: unknown };
      try {
        prepared = prepareRemoteSessionRequest(payload, {
          encrypt: options.encrypt === true && !isSafeMethod(method),
          ...(Object.prototype.hasOwnProperty.call(options, 'remoteSessionToken')
            ? { remoteSessionToken: options.remoteSessionToken ?? null }
            : {}),
        });
      } catch (error) {
        const reason = readRemoteAuthRepairReasonFromError(error);
        if (allowPrepareRepair && reason && repairRemoteSessionAuth) {
          const repaired = await repairRemoteSessionAuth(reason);
          if (repaired) {
            return execute(false);
          }
        }
        throw error;
      }
      const headers: Record<string, string> = {
        ...prepared.headers,
        ...(options.extraHeaders ?? {}),
      };

      if (isSafeMethod(method)) {
        delete headers['Content-Type'];
        delete headers['content-type'];
      } else if (!headers['Content-Type'] && !headers['content-type']) {
        headers['Content-Type'] = 'application/json';
      }

      return fetch(url, {
        method,
        headers,
        credentials: options.credentials ?? 'include',
        ...(isSafeMethod(method) ? {} : { body: JSON.stringify(prepared.jsonBody) }),
        ...(options.signal ? { signal: options.signal } : {}),
      });
    };

    let response = await execute();
    if (response.status === 401) {
      await refreshAccessTokenSafely();
      response = await execute();
    }
    if ((response.status === 400 || response.status === 401 || response.status === 403) && repairRemoteSessionAuth) {
      const reason = await readResponseReason(response, parseRemoteJsonResponse);
      if (reason) {
        const repaired = await repairRemoteSessionAuth(reason);
        if (repaired) {
          response = await execute(false);
        }
      }
    }
    return response;
  };

  const requestJson = async <T>(
    url: string,
    options: RuntimeRequestOptions = {}
  ): Promise<{ response: Response; data: T | null }> => {
    let response = await request(url, options);
    if (!response.ok) {
      return { response, data: null };
    }
    try {
      const data = await parseRemoteJsonResponse<T>(response);
      return { response, data };
    } catch (error) {
      const reason = readRemoteAuthRepairReasonFromError(error);
      if (!reason || !repairRemoteSessionAuth) {
        throw error;
      }
      const repaired = await repairRemoteSessionAuth(reason);
      if (!repaired) {
        throw error;
      }
      response = await request(url, options);
      if (!response.ok) {
        return { response, data: null };
      }
      const data = await parseRemoteJsonResponse<T>(response);
      return { response, data };
    }
  };

  return {
    client,
    request,
    requestJson,
  };
};

export type MobileRemoteRuntimeRequester = ReturnType<typeof createMobileRemoteRuntimeRequester>;
