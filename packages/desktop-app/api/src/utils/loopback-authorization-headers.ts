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
  const authorization = readStringHeader(requestHeaders, 'authorization');
  if (authorization) headers.Authorization = authorization;

  for (const headerName of [
    'x-aglit-authorization',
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

  const cloudflareEmail =
    readStringHeader(requestHeaders, 'x-cloudflare-oauth-email') ||
    readStringHeader(requestHeaders, 'cf-access-authenticated-user-email');
  if (cloudflareEmail) headers['x-cloudflare-oauth-email'] = cloudflareEmail;

  return headers;
};
