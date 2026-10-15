type RequestHeaderValue = string | string[] | undefined;

type RequestHeaders = Record<string, RequestHeaderValue>;

const readStringHeader = (headers: RequestHeaders, name: string): string | undefined => {
  const value = headers[name];
  return typeof value === 'string' ? value : undefined;
};

export const copyLoopbackAuthorizationHeaders = (
  requestHeaders: RequestHeaders
): Record<string, string> => {
  const headers: Record<string, string> = {};
  for (const headerName of [
    'x-aglit-user-token',
    'x-aglit-model-proxy-token',
    'x-api-key',
    'x-aglit-user-email',
    'x-aglit-worker-email-version',
    'x-aglit-worker-email-algorithm',
    'x-aglit-worker-email-timestamp',
    'x-aglit-worker-email-nonce',
    'x-aglit-worker-email-signature',
  ]) {
    const value = readStringHeader(requestHeaders, headerName);
    if (value) headers[headerName] = value;
  }

  return headers;
};
