const LOCAL_DEV_HOSTNAMES = new Set(['localhost', '127.0.0.1', '0.0.0.0']);

const normalizeRedirectUrl = (parsed: URL): string | null => {
  const normalized = parsed.hostname.trim().toLowerCase();
  if (LOCAL_DEV_HOSTNAMES.has(normalized) || normalized.endsWith('.localhost')) {
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.toString();
  }

  if (
    normalized === 'aglit.ai' ||
    normalized === 'app.aglit.ai' ||
    normalized.endsWith('.aglit.ai')
  ) {
    const canonical = new URL(parsed.toString());
    canonical.protocol = 'https:';
    canonical.hostname = 'app.aglit.ai';
    canonical.port = '';
    return canonical.toString();
  }

  return null;
};

export const normalizePostLoginRedirect = (value: string | null | undefined): string | null => {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return null;
  }

  try {
    const parsed = new URL(value.trim());
    if (
      (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
      parsed.username ||
      parsed.password
    ) {
      return null;
    }
    return normalizeRedirectUrl(parsed);
  } catch {
    return null;
  }
};

export const extractPostLoginRedirectFromSearch = (
  search: string
): {
  redirectTo: string | null;
  nextSearch: string;
} => {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const redirectTo = normalizePostLoginRedirect(params.get('redirectTo'));
  params.delete('redirectTo');
  const nextSearch = params.toString();
  return {
    redirectTo,
    nextSearch: nextSearch.length > 0 ? `?${nextSearch}` : '',
  };
};

export const hasOAuthCallbackParams = (search: string): boolean => {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  return (
    params.has('code') ||
    params.has('oauth_token') ||
    params.has('apple_id_token') ||
    params.has('error') ||
    params.has('apple_error')
  );
};
