import * as fs from 'fs';
import * as path from 'path';
import { parse as parseToml } from 'toml';
import { Construct } from 'constructs';
import { App, TerraformOutput, TerraformStack } from 'cdktf';
import { CloudflareProvider } from '@cdktf/provider-cloudflare/lib/provider';
import {
  WorkersScript,
  WorkersScriptBindings,
} from '@cdktf/provider-cloudflare/lib/workers-script';
import { WorkersRoute } from '@cdktf/provider-cloudflare/lib/workers-route';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `Environment variable ${name} must be set before running the CDKTF deploy script.`
    );
  }
  return value;
}

function resolveWorkerAsset(relativePath: string): string {
  const absPath = path.resolve(__dirname, '..', 'dist', 'bundle', relativePath);
  if (!fs.existsSync(absPath)) {
    throw new Error(
      `Expected worker bundle at ${absPath}. Run "pnpm run build" in packages/public-api before deploying.`
    );
  }
  return absPath;
}

function escapeTerraformInterpolation(source: string): string {
  return source.replace(/\$\{/g, () => '$${');
}

type ConfigSource = Record<string, string | undefined>;

interface WranglerConfig {
  name?: string;
  compatibility_date?: string;
  compatibility_flags?: unknown;
  vars?: Record<string, unknown>;
  kv_namespaces?: Array<{
    binding?: string;
    id?: string;
    preview_id?: string;
  }>;
}

function loadWranglerConfig(fileName: string): WranglerConfig {
  const filePath = path.resolve(__dirname, '..', fileName);
  if (!fs.existsSync(filePath)) {
    throw new Error(`Missing required Wrangler config file at ${filePath}`);
  }

  const contents = fs.readFileSync(filePath, 'utf8');
  try {
    return parseToml(contents) as WranglerConfig;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to parse ${fileName}: ${message}`);
  }
}

function toStringRecord(input?: Record<string, unknown>): Record<string, string> {
  if (!input) {
    return {};
  }

  return Object.entries(input).reduce<Record<string, string>>((acc, [key, value]) => {
    if (typeof value === 'string' && value.length > 0) {
      acc[key] = value;
    }
    return acc;
  }, {});
}

function mergeRecords(
  ...records: Array<Record<string, string> | undefined>
): Record<string, string> {
  return records.reduce<Record<string, string>>((acc, record) => {
    if (!record) {
      return acc;
    }
    Object.entries(record).forEach(([key, value]) => {
      if (typeof value === 'string' && value.length > 0) {
        acc[key] = value;
      }
    });
    return acc;
  }, {});
}

function collectKvBindings(...configs: Array<WranglerConfig | undefined>): Record<string, string> {
  return configs.reduce<Record<string, string>>((acc, config) => {
    config?.kv_namespaces?.forEach(namespace => {
      const binding = namespace?.binding;
      const id = namespace?.id;
      if (binding && id && id.length > 0) {
        acc[binding] = id;
      }
    });
    return acc;
  }, {});
}

function buildKvEnvSource(kvBindings: Record<string, string>): ConfigSource {
  const result: ConfigSource = {};
  Object.entries(kvBindings).forEach(([binding, id]) => {
    result[`CF_${binding}_NAMESPACE_ID`] = id;
  });
  return result;
}

function ensureStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }

  const normalized = value
    .map(item => (typeof item === 'string' ? item.trim() : `${item}`.trim()))
    .filter(item => item.length > 0);

  return normalized.length > 0 ? normalized : undefined;
}

function getCompatibilityFlags(envKey: string, defaultFlags?: string[]): string[] | undefined {
  const fromEnv = process.env[envKey];
  if (fromEnv) {
    const parsed = fromEnv
      .split(',')
      .map(flag => flag.trim())
      .filter(flag => flag.length > 0);
    return parsed.length > 0 ? parsed : undefined;
  }
  return defaultFlags;
}

function getConfigValue(
  key: string,
  options: {
    aliases?: string[];
    sources?: ConfigSource[];
    fallback?: string;
    required?: boolean;
  } = {}
): string | undefined {
  const { aliases = [], sources = [], fallback, required = false } = options;
  const keys = [key, ...aliases];

  for (const currentKey of keys) {
    const fromEnv = process.env[currentKey];
    if (typeof fromEnv === 'string' && fromEnv.length > 0) {
      return fromEnv;
    }
  }

  for (const source of sources) {
    if (!source) {
      continue;
    }
    for (const currentKey of keys) {
      const value = source[currentKey];
      if (typeof value === 'string' && value.length > 0) {
        return value;
      }
    }
  }

  if (fallback !== undefined) {
    return fallback;
  }

  if (required) {
    throw new Error(
      `Configuration value ${key} must be provided via environment variables or Wrangler config.`
    );
  }

  return undefined;
}

class PublicApiInfraStack extends TerraformStack {
  constructor(scope: Construct, id: string) {
    super(scope, id);

    const apiToken = requireEnv('CLOUDFLARE_API_TOKEN');
    const accountId = requireEnv('CLOUDFLARE_ACCOUNT_ID');
    const zoneId = requireEnv('CLOUDFLARE_ZONE_ID');

    const publicApiConfig = loadWranglerConfig('wrangler.toml');
    const subdomainConfig = loadWranglerConfig('wrangler-subdomain-proxy.toml');

    const wranglerVars = mergeRecords(
      toStringRecord(publicApiConfig.vars),
      toStringRecord(subdomainConfig.vars)
    );
    const kvBindings = collectKvBindings(publicApiConfig, subdomainConfig);
    const kvEnvSource = buildKvEnvSource(kvBindings);

    const domain =
      getConfigValue('DOMAIN', {
        aliases: ['CLOUDFLARE_DOMAIN', 'DOMAIN_NAME', 'AGLIT_REMOTE_DOMAIN', 'AGLIT_DOMAIN'],
        sources: [wranglerVars],
        fallback: 'aglit.ai',
      }) ?? 'aglit.ai';

    const appHost =
      getConfigValue('APP_HOST', {
        aliases: ['AGLIT_APP_HOST'],
        sources: [wranglerVars],
        fallback: `app.${domain}`,
      }) ?? `app.${domain}`;

    new CloudflareProvider(this, 'cloudflare', {
      apiToken,
    });

    const publicApiScriptName =
      getConfigValue('PUBLIC_API_WORKER_NAME', {
        sources: [{ PUBLIC_API_WORKER_NAME: publicApiConfig?.name }],
        fallback: publicApiConfig?.name ?? 'aglit-public-api',
      }) ?? 'aglit-public-api';
    const publicApiCompatibilityDate =
      getConfigValue('PUBLIC_API_COMPATIBILITY_DATE', {
        sources: [{ PUBLIC_API_COMPATIBILITY_DATE: publicApiConfig?.compatibility_date }],
        fallback: publicApiConfig?.compatibility_date ?? '2024-09-23',
      }) ?? '2024-09-23';
    const publicApiCompatibilityFlags = getCompatibilityFlags(
      'PUBLIC_API_COMPATIBILITY_FLAGS',
      ensureStringArray(publicApiConfig?.compatibility_flags)
    );
    const publicApiPlainTextEnv: Record<string, string | undefined> = {
      ENVIRONMENT: getConfigValue('PUBLIC_API_ENVIRONMENT', {
        aliases: ['ENVIRONMENT'],
        sources: [wranglerVars],
        fallback: 'production',
      }),
      GOOGLE_CLIENT_ID: getConfigValue('GOOGLE_CLIENT_ID', {
        sources: [wranglerVars],
        required: true,
      }),
      GOOGLE_CLIENT_SECRET: getConfigValue('GOOGLE_CLIENT_SECRET', {
        sources: [wranglerVars],
        required: true,
      }),
      CLOUDFLARE_ACCOUNT_ID: accountId,
      STRIPE_PRO_PRICE_ID: getConfigValue('STRIPE_PRO_PRICE_ID', {
        sources: [wranglerVars],
        required: true,
      }),
      STRIPE_BUSINESS_PRICE_ID: getConfigValue('STRIPE_BUSINESS_PRICE_ID', {
        sources: [wranglerVars],
        required: true,
      }),
      STRIPE_ENTERPRISE_PRICE_ID: getConfigValue('STRIPE_ENTERPRISE_PRICE_ID', {
        sources: [wranglerVars],
        required: true,
      }),
      STRIPE_SECRET_KEY: getConfigValue('STRIPE_SECRET_KEY', {
        sources: [wranglerVars],
        required: true,
      }),
      STRIPE_WEBHOOK_SECRET: getConfigValue('STRIPE_WEBHOOK_SECRET', {
        sources: [wranglerVars],
        required: true,
      }),
      DOMAIN_NAME: domain,
    };
    const publicApiKvBindings: Record<string, string | undefined> = {
      USER_REGISTRY: getConfigValue('CF_USER_REGISTRY_NAMESPACE_ID', {
        sources: [kvEnvSource],
        required: true,
      }),
      SUBDOMAIN_REGISTRY: getConfigValue('CF_SUBDOMAIN_REGISTRY_NAMESPACE_ID', {
        sources: [kvEnvSource],
        required: true,
      }),
      SUBSCRIPTION_REGISTRY: getConfigValue('CF_SUBSCRIPTION_REGISTRY_NAMESPACE_ID', {
        sources: [kvEnvSource],
        required: true,
      }),
    };

    const publicApiWorker = this.createWorkerScript('publicApiWorker', {
      accountId,
      scriptName: publicApiScriptName,
      bundlePath: path.join('public-api', 'public-api-worker.js'),
      compatibilityDate: publicApiCompatibilityDate,
      compatibilityFlags: publicApiCompatibilityFlags,
      plainTextEnv: publicApiPlainTextEnv,
      secretTextEnvKeys: ['GOOGLE_CLIENT_SECRET', 'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'],
      kvBindings: publicApiKvBindings,
    });

    const subdomainScriptName =
      getConfigValue('SUBDOMAIN_PROXY_WORKER_NAME', {
        sources: [{ SUBDOMAIN_PROXY_WORKER_NAME: subdomainConfig?.name }],
        fallback: subdomainConfig?.name ?? 'aglit-subdomain-proxy',
      }) ?? 'aglit-subdomain-proxy';
    const subdomainCompatibilityDate =
      getConfigValue('SUBDOMAIN_PROXY_COMPATIBILITY_DATE', {
        sources: [{ SUBDOMAIN_PROXY_COMPATIBILITY_DATE: subdomainConfig?.compatibility_date }],
        fallback: subdomainConfig?.compatibility_date ?? '2024-09-23',
      }) ?? '2024-09-23';
    const subdomainCompatibilityFlags = getCompatibilityFlags(
      'SUBDOMAIN_PROXY_COMPATIBILITY_FLAGS',
      ensureStringArray(subdomainConfig?.compatibility_flags)
    );
    const subdomainPlainTextEnv: Record<string, string | undefined> = {
      ENVIRONMENT: getConfigValue('SUBDOMAIN_PROXY_ENVIRONMENT', {
        aliases: ['ENVIRONMENT'],
        sources: [wranglerVars],
        fallback: 'production',
      }),
      DOMAIN_NAME: domain,
      CLOUDFLARE_ACCOUNT_ID: accountId,
    };
    const subdomainKvBindings: Record<string, string | undefined> = {
      SUBDOMAIN_REGISTRY: getConfigValue('CF_SUBDOMAIN_REGISTRY_NAMESPACE_ID', {
        sources: [kvEnvSource],
        required: true,
      }),
    };

    const subdomainProxyWorker = this.createWorkerScript('subdomainProxyWorker', {
      accountId,
      scriptName: subdomainScriptName,
      bundlePath: path.join('subdomain', 'subdomain-proxy-worker.js'),
      compatibilityDate: subdomainCompatibilityDate,
      compatibilityFlags: subdomainCompatibilityFlags,
      plainTextEnv: subdomainPlainTextEnv,
      secretTextEnvKeys: [],
      kvBindings: subdomainKvBindings,
    });

    const publicApiPatterns = [
      `${appHost}/api/users*`,
      `${appHost}/api/subdomains*`,
      `${appHost}/api/subscriptions*`,
      `${appHost}/remote-access*`,
      `${appHost}/agents*`,
      `${appHost}/chats*`,
    ];

    publicApiPatterns.forEach((pattern, index) => {
      new WorkersRoute(this, `publicApiRoute${index}`, {
        zoneId,
        pattern,
        script: publicApiWorker.scriptName,
      });
    });

    new WorkersRoute(this, 'subdomainProxyRoute', {
      zoneId,
      pattern: `*.${domain}/*`,
      script: subdomainProxyWorker.scriptName,
    });

    new TerraformOutput(this, 'domain', {
      value: domain,
    });

    new TerraformOutput(this, 'appHost', {
      value: appHost,
    });
  }

  private createWorkerScript(
    id: string,
    options: {
      accountId: string;
      scriptName: string;
      bundlePath: string;
      compatibilityDate: string;
      compatibilityFlags?: string[];
      plainTextEnv?: Record<string, string | undefined>;
      secretTextEnvKeys?: string[];
      kvBindings?: Record<string, string | undefined>;
    }
  ): WorkersScript {
    const assetPath = resolveWorkerAsset(options.bundlePath);
    const moduleFileName = path.basename(assetPath);
    let content = fs.readFileSync(assetPath, 'utf8');
    const beforeCount = (content.match(/\$\{/g) || []).length;
    content = escapeTerraformInterpolation(content);
    const afterCount = (content.match(/\$\{/g) || []).length;
    if (beforeCount !== afterCount) {
      console.log(`[${id}] escaped ${beforeCount - afterCount} interpolation sequence(s)`);
    } else if (beforeCount > 0) {
      console.warn(
        `[${id}] warning: still found ${afterCount} unescaped interpolation sequence(s)`
      );
    }

    const bindings: WorkersScriptBindings[] = [];

    const secretKeys = new Set(options.secretTextEnvKeys ?? []);

    Object.entries(options.plainTextEnv ?? {}).forEach(([name, value]) => {
      if (typeof value === 'string' && value.length > 0) {
        if (secretKeys.has(name)) {
          bindings.push({ name, type: 'secret_text', text: value });
        } else {
          bindings.push({ name, type: 'plain_text', text: value });
        }
      }
    });

    Object.entries(options.kvBindings ?? {}).forEach(([name, namespaceId]) => {
      if (typeof namespaceId === 'string' && namespaceId.length > 0) {
        bindings.push({ name, type: 'kv_namespace', namespaceId });
      }
    });

    bindings.sort((a, b) => a.name.localeCompare(b.name));

    const scriptConfig: ConstructorParameters<typeof WorkersScript>[2] = {
      accountId: options.accountId,
      scriptName: options.scriptName,
      content,
      mainModule: moduleFileName,
      compatibilityDate: options.compatibilityDate,
      bindings,
      compatibilityFlags: options.compatibilityFlags,
    };

    const scriptResource = new WorkersScript(this, id, scriptConfig);

    // Workaround for Cloudflare provider bug with inconsistent computed values
    // Use precondition to prevent the apply from failing
    scriptResource.addOverride('lifecycle', {
      create_before_destroy: true,
    });

    return scriptResource;
  }
}

const app = new App();
new PublicApiInfraStack(app, 'public-api-infra');
app.synth();
