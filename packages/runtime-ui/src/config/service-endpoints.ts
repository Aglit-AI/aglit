import { privateDevAccountValue } from '../../../types/src/private-dev-account';
import { DEFAULT_PUBLIC_API_ROOT_URL } from '@aglit-ai/public-api-client';
import { resolvePublicAccountOrigin } from './publicAccountOrigin';

/** Shared links and API fallbacks follow the selected build and verified native account. */
export function getPublicAppOrigin(): string {
  const privateDevOrigin = privateDevAccountValue('appOrigin', '');
  if (privateDevOrigin) return resolvePublicAccountOrigin(privateDevOrigin);
  const env = import.meta.env;
  const candidates = [env?.VITE_APP_HOST, env?.VITE_PUBLIC_CHAT_BASE_URL, env?.VITE_PUBLIC_API_BASE_URL,
    typeof window === 'undefined' ? undefined : window.location.origin];
  for (const value of candidates) {
    if (typeof value !== 'string' || !value.trim()) continue;
    try {
      const url = new URL(value);
      if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password)
        return resolvePublicAccountOrigin(url.origin);
    } catch { /* Try the next configured origin. */ }
  }
  return resolvePublicAccountOrigin(env?.DEV ? 'https://console.aglit.app' : DEFAULT_PUBLIC_API_ROOT_URL);
}
