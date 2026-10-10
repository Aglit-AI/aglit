import {
  redactDatadogAttributes,
  redactDatadogTag,
  redactDatadogText,
} from './datadog-redaction';
import { getLoggingContext } from '../../utils/logging-context';

export type DatadogLogLevel = 'info' | 'warn' | 'error';

export interface DatadogLogInput {
  message: string;
  level?: DatadogLogLevel;
  tags?: string[];
  source?: string;
  service?: string;
  attributes?: Record<string, unknown>;
}

interface DatadogConfig {
  apiKey: string;
  logsHost: string;
  service: string;
  env?: string;
}

interface DatadogLogsClient {
  enabled: boolean;
  send: (logs: DatadogLogInput[]) => Promise<void>;
}

const DEFAULT_SITE = 'datadoghq.com';
const DEFAULT_SERVICE = 'aglit-desktop-app';
const DEFAULT_SOURCE = 'desktop-api';

let cachedClient: DatadogLogsClient | null = null;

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

const isProductionEnv = (envName?: string): boolean => {
  if (!envName) {
    return false;
  }
  const normalized = envName.trim().toLowerCase();
  return normalized === 'production' || normalized.startsWith('prod');
};

const resolveConfig = (): DatadogConfig | null => {
  const envName =
    process.env.AGLIT_DATADOG_ENV || process.env.DATADOG_ENV || process.env.NODE_ENV || '';
  const forceEnabled = process.env.AGLIT_DATADOG_FORCE_ENABLE === '1';
  if (!forceEnabled && !isProductionEnv(envName)) {
    return null;
  }

  const enabledRaw = process.env.AGLIT_DATADOG_LOGS_ENABLED ?? process.env.DATADOG_LOGS_ENABLED;
  if (enabledRaw) {
    const enabled = enabledRaw.trim().toLowerCase();
    if (enabled === '0' || enabled === 'false' || enabled === 'off') {
      return null;
    }
  }

  const apiKey =
    process.env.AGLIT_DATADOG_API_KEY ||
    process.env.DATADOG_API_KEY ||
    process.env.DD_API_KEY;
  if (!apiKey) {
    return null;
  }

  const logsHost = resolveLogsHost(
    process.env.AGLIT_DATADOG_SITE || process.env.DATADOG_SITE || DEFAULT_SITE
  );
  const service =
    (process.env.AGLIT_DATADOG_SERVICE || process.env.DATADOG_SERVICE || DEFAULT_SERVICE).trim() ||
    DEFAULT_SERVICE;
  return { apiKey, logsHost, service, env: envName || undefined };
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

const createClient = (): DatadogLogsClient => {
  const config = resolveConfig();
  if (!config) {
    return { enabled: false, send: async () => undefined };
  }

  const baseTags = buildBaseTags(config.service, config.env);
  const url = `https://${config.logsHost}/v1/input`;

  return {
    enabled: true,
    send: async logs => {
      if (logs.length === 0) {
        return;
      }
      const payload = logs.map(log => {
        const tags = (log.tags ? baseTags.concat(log.tags) : baseTags).map(redactDatadogTag);
        return {
          message: redactDatadogText(log.message),
          status: log.level ?? 'info',
          service: log.service ?? config.service,
          ddsource: log.source ?? DEFAULT_SOURCE,
          ddtags: tags.join(','),
          ...(redactDatadogAttributes({ ...getLoggingContext(), ...log.attributes }) ?? {}),
        };
      });
      try {
        await fetch(url, {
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
    },
  };
};

export const getDatadogLogsClient = (): DatadogLogsClient => {
  if (!cachedClient) {
    cachedClient = createClient();
  }
  return cachedClient;
};
