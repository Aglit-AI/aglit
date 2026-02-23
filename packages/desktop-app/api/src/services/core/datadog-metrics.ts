import { redactDatadogTag } from './datadog-redaction.js';
export type DatadogMetricType = 'count' | 'gauge' | 'rate' | 'distribution';

export interface DatadogMetricInput {
  metric: string;
  type: DatadogMetricType;
  value: number;
  tags?: string[];
}

interface DatadogConfig {
  apiKey: string;
  site: string;
  service: string;
  env?: string;
}

interface DatadogMetricsClient {
  enabled: boolean;
  send: (metrics: DatadogMetricInput[]) => Promise<void>;
}

const DEFAULT_SITE = 'datadoghq.com';
const DEFAULT_SERVICE = 'aglit-desktop-app';

let cachedClient: DatadogMetricsClient | null = null;

const normalizeSite = (site: string): string => {
  const trimmed = site.trim();
  if (!trimmed) {
    return DEFAULT_SITE;
  }
  const withoutProtocol = trimmed.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  return withoutProtocol.startsWith('api.') ? withoutProtocol : `api.${withoutProtocol}`;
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

  const enabledRaw =
    process.env.AGLIT_DATADOG_METRICS_ENABLED ?? process.env.DATADOG_METRICS_ENABLED;
  if (enabledRaw === '0') {
    return null;
  }

  const apiKey =
    process.env.AGLIT_DATADOG_API_KEY || process.env.DATADOG_API_KEY || process.env.DD_API_KEY;
  if (!apiKey) {
    return null;
  }

  const site = normalizeSite(
    process.env.AGLIT_DATADOG_SITE || process.env.DATADOG_SITE || DEFAULT_SITE
  );
  const service =
    (process.env.AGLIT_DATADOG_SERVICE || process.env.DATADOG_SERVICE || DEFAULT_SERVICE).trim() ||
    DEFAULT_SERVICE;
  const resolvedEnvName = envName.trim();
  return { apiKey, site, service, env: resolvedEnvName || undefined };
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

const createClient = (): DatadogMetricsClient => {
  const config = resolveConfig();
  if (!config) {
    return { enabled: false, send: async () => undefined };
  }

  const baseTags = buildBaseTags(config.service, config.env);
  const url = `https://${config.site}/api/v1/series`;

  return {
    enabled: true,
    send: async metrics => {
      if (metrics.length === 0) {
        return;
      }
      const timestamp = Math.floor(Date.now() / 1000);
      const series = metrics.map(metric => ({
        metric: metric.metric,
        type: metric.type,
        points: [[timestamp, metric.value]],
        tags: (metric.tags ? baseTags.concat(metric.tags) : baseTags).map(redactDatadogTag),
      }));
      try {
        await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'DD-API-KEY': config.apiKey,
          },
          body: JSON.stringify({ series }),
        });
      } catch (_error) {
        // Intentionally ignore Datadog errors to avoid impacting requests.
      }
    },
  };
};

export const getDatadogMetricsClient = (): DatadogMetricsClient => {
  if (!cachedClient) {
    cachedClient = createClient();
  }
  return cachedClient;
};
