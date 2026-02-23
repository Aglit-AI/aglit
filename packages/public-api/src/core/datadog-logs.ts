import { redactDatadogAttributes, redactDatadogTag, redactDatadogText } from './datadog-redaction';

export type DatadogLogLevel = 'info' | 'warn' | 'error';

export interface DatadogLogInput {
  message: string;
  level?: DatadogLogLevel;
  tags?: string[];
  source?: string;
  service?: string;
  attributes?: Record<string, unknown>;
}

export interface DatadogLogsEnv {
  AGLIT_DATADOG_FORCE_ENABLE?: string;
  AGLIT_DATADOG_LOGS_ENABLED?: string;
  DATADOG_LOGS_ENABLED?: string;
  AGLIT_DATADOG_API_KEY?: string;
  DATADOG_API_KEY?: string;
  DD_API_KEY?: string;
  AGLIT_DATADOG_SITE?: string;
  DATADOG_SITE?: string;
  AGLIT_DATADOG_SERVICE?: string;
  DATADOG_SERVICE?: string;
  AGLIT_DATADOG_ENV?: string;
  DATADOG_ENV?: string;
  ENVIRONMENT?: string;
}

interface DatadogConfig {
  apiKey: string;
  logsHost: string;
  service: string;
  env?: string;
}

const DEFAULT_SITE = 'datadoghq.com';
const DEFAULT_SERVICE = 'aglit-public-api';
const DEFAULT_SOURCE = 'cloudflare-worker';

const isProductionEnv = (envName?: string): boolean => {
  if (!envName) {
    return false;
  }
  const normalized = envName.trim().toLowerCase();
  return normalized === 'production' || normalized.startsWith('prod');
};

const normalizeSite = (site: string): string => {
  const trimmed = site.trim();
  if (!trimmed) {
    return DEFAULT_SITE;
  }
  return trimmed.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
};

const resolveLogsHost = (site: string): string => {
  const normalized = normalizeSite(site);
  if (normalized.startsWith('http-intake.logs.')) {
    return normalized;
  }
  const base = normalized.startsWith('api.') ? normalized.slice(4) : normalized;
  return `http-intake.logs.${base}`;
};

const resolveConfig = (env: DatadogLogsEnv): DatadogConfig | null => {
  const envName = (env.AGLIT_DATADOG_ENV || env.DATADOG_ENV || env.ENVIRONMENT || '').trim();
  const forceEnabled = env.AGLIT_DATADOG_FORCE_ENABLE === '1';
  if (!forceEnabled && !isProductionEnv(envName)) {
    return null;
  }

  const enabledRaw = env.AGLIT_DATADOG_LOGS_ENABLED ?? env.DATADOG_LOGS_ENABLED;
  if (!enabledRaw) {
    return null;
  }
  const enabled = enabledRaw.trim().toLowerCase();
  if (enabled === '0' || enabled === 'false' || enabled === 'off') {
    return null;
  }

  const apiKey = env.AGLIT_DATADOG_API_KEY || env.DATADOG_API_KEY || env.DD_API_KEY;
  if (!apiKey) {
    return null;
  }

  const site = resolveLogsHost(env.AGLIT_DATADOG_SITE || env.DATADOG_SITE || DEFAULT_SITE);
  const service =
    (env.AGLIT_DATADOG_SERVICE || env.DATADOG_SERVICE || DEFAULT_SERVICE).trim() || DEFAULT_SERVICE;
  return { apiKey, logsHost: site, service, env: envName || undefined };
};

const resolveNamespace = (env?: string): string | null => {
  if (!env) {
    return null;
  }
  const normalized = env.toLowerCase();
  if (normalized.startsWith('prod')) {
    return 'prod';
  }
  if (
    normalized.startsWith('dev') ||
    normalized.startsWith('local') ||
    normalized.startsWith('test')
  ) {
    return 'dev';
  }
  if (normalized.startsWith('stag')) {
    return 'staging';
  }
  return normalized.replace(/[^a-z0-9_-]+/g, '-');
};

const buildBaseTags = (service: string, env?: string): string[] => {
  const tags = [`service:${service}`];
  if (env) {
    tags.push(`env:${env}`);
  }
  const namespace = resolveNamespace(env);
  if (namespace) {
    tags.push(`namespace:${namespace}`);
  }
  return tags;
};

export const sendDatadogLogs = async (
  env: DatadogLogsEnv,
  logs: DatadogLogInput[]
): Promise<void> => {
  if (logs.length === 0) {
    return;
  }

  const config = resolveConfig(env);
  if (!config) {
    return;
  }

  const baseTags = buildBaseTags(config.service, config.env);
  const payload = logs.map(log => {
    const tags = (log.tags ? baseTags.concat(log.tags) : baseTags).map(redactDatadogTag);
    return {
      message: redactDatadogText(log.message),
      status: log.level ?? 'info',
      service: log.service ?? config.service,
      ddsource: log.source ?? DEFAULT_SOURCE,
      ddtags: tags.join(','),
      ...(redactDatadogAttributes(log.attributes) ?? {}),
    };
  });

  try {
    await fetch(`https://${config.logsHost}/v1/input`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'DD-API-KEY': config.apiKey,
      },
      body: JSON.stringify(payload),
    });
  } catch (_error) {
    // Intentionally ignore Datadog errors to avoid impacting requests.
  }
};
