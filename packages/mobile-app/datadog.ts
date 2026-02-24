import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';

const EMAIL_PATTERN = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const UUID_PATTERN =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi;
const UNIX_PATH_PATTERN = /(?:^|[\s"'`])\/(?:Users|home|var|private|tmp|etc)\/[^\s"'`]+/g;
const WINDOWS_PATH_PATTERN = /\b[A-Za-z]:\\(?:[^\\\s"'`]+\\)*[^\\\s"'`]+/g;
const CREDENTIAL_PATTERN =
  /\b(api[_-]?key|token|secret|password|authorization|cookie)\b\s*[:=]\s*[^\s,;]+/gi;

const redactText = (value: string): string =>
  value
    .replace(EMAIL_PATTERN, '[redacted:email]')
    .replace(UUID_PATTERN, '[redacted:id]')
    .replace(UNIX_PATH_PATTERN, ' [redacted:path]')
    .replace(WINDOWS_PATH_PATTERN, '[redacted:path]')
    .replace(CREDENTIAL_PATTERN, '$1=[redacted]');

const stripTrailingSlashes = (value: string): string => value.replace(/\/+$/, '');
const normalizeApiBaseUrl = (value: string): string => stripTrailingSlashes(value.trim());

const isProd = (): boolean => {
  const env = (process.env.EXPO_PUBLIC_ENVIRONMENT || 'development').trim().toLowerCase();
  return env === 'production' || env.startsWith('prod');
};

const shouldEnable = (): boolean => {
  if (!isProd()) {
    return false;
  }
  const raw = (process.env.EXPO_PUBLIC_DATADOG_LOGS_ENABLED || '').trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'on';
};

let initialized = false;
let cachedAccessToken: string | null = null;

const getConfig = () => {
  if (!shouldEnable()) {
    return null;
  }
  const apiBaseUrl = normalizeApiBaseUrl(
    process.env.EXPO_PUBLIC_API_BASE_URL || 'https://app.aglit.ai/api'
  );
  const service = (process.env.EXPO_PUBLIC_DATADOG_SERVICE || 'aglit-mobile-app').trim();
  const env = (
    process.env.EXPO_PUBLIC_DATADOG_ENV ||
    process.env.EXPO_PUBLIC_ENVIRONMENT ||
    'production'
  ).trim();
  return {
    url: `${apiBaseUrl}/users/me/telemetry`,
    service: service || 'aglit-mobile-app',
    env: env || 'production',
  };
};

export const initMobileDatadog = (): void => {
  initialized = true;
};

export const setMobileTelemetryAccessToken = (token: string | null | undefined): void => {
  cachedAccessToken = typeof token === 'string' && token.trim().length > 0 ? token.trim() : null;
};

const getBearerAccessToken = async (): Promise<string | null> => {
  if (cachedAccessToken) {
    return cachedAccessToken.startsWith('Bearer ')
      ? cachedAccessToken
      : `Bearer ${cachedAccessToken}`;
  }
  try {
    const storedToken = await SecureStore.getItemAsync('accessToken');
    if (!storedToken || storedToken.trim().length === 0) {
      return null;
    }
    return storedToken.startsWith('Bearer ') ? storedToken : `Bearer ${storedToken}`;
  } catch {
    return null;
  }
};

export const trackMobileError = async (error: unknown, isFatal = false): Promise<void> => {
  if (!initialized) {
    return;
  }
  const config = getConfig();
  if (!config) {
    return;
  }

  const message =
    error instanceof Error ? error.message : typeof error === 'string' ? error : 'Unknown error';
  const stack = error instanceof Error ? error.stack : undefined;
  const tags = [
    `service:${config.service}`,
    `env:${config.env}`,
    `platform:${Platform.OS}`,
    `fatal:${isFatal ? 'true' : 'false'}`,
  ];

  const authToken = await getBearerAccessToken();
  if (!authToken) {
    return;
  }

  try {
    const payload = {
      source: 'mobile-app',
      metrics: [
        {
          metric: 'aglit.mobile_app.client_error',
          type: 'count',
          value: 1,
          tags,
        },
      ],
      logs: [
        {
          message: redactText(message),
          level: 'error',
          tags,
          attributes: {
            service: config.service,
            env: config.env,
            ddsource: 'react-native',
            platform: Platform.OS,
            fatal: isFatal,
            stack: stack ? redactText(stack) : undefined,
          },
        },
      ],
    };

    await fetch(config.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: authToken,
      },
      body: JSON.stringify(payload),
    });
  } catch {
    // Never throw from telemetry.
  }
};
