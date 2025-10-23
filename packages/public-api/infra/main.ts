import * as fs from 'fs';
import * as path from 'path';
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

function optionalEnv(name: string, fallback?: string): string | undefined {
  const value = process.env[name];
  if (value && value.length > 0) {
    return value;
  }
  return fallback;
}

function envOrDefault(name: string, fallback: string): string {
  return optionalEnv(name, fallback) ?? fallback;
}

function resolveWorkerAsset(relativePath: string): string {
  const absPath = path.resolve(__dirname, '..', 'dist', 'worker', relativePath);
  if (!fs.existsSync(absPath)) {
    throw new Error(
      `Expected worker bundle at ${absPath}. Run "npm run build" in packages/public-api before deploying.`
    );
  }
  return absPath;
}

function escapeTerraformInterpolation(source: string): string {
  return source.replace(/\$\{/g, '$${');
}

class PublicApiInfraStack extends TerraformStack {
  constructor(scope: Construct, id: string) {
    super(scope, id);

    const apiToken = requireEnv('CLOUDFLARE_API_TOKEN');
    const accountId = requireEnv('CLOUDFLARE_ACCOUNT_ID');
    const zoneId = requireEnv('CLOUDFLARE_ZONE_ID');

    const domain =
      optionalEnv('DOMAIN') ||
      optionalEnv('AGLIT_REMOTE_DOMAIN') ||
      optionalEnv('AGLIT_DOMAIN') ||
      'aglit.ai';
    const appHost = optionalEnv('APP_HOST') || optionalEnv('AGLIT_APP_HOST') || `app.${domain}`;

    new CloudflareProvider(this, 'cloudflare', {
      apiToken,
    });

    const publicApiWorker = this.createWorkerScript('publicApiWorker', {
      accountId,
      scriptName: envOrDefault('PUBLIC_API_WORKER_NAME', 'aglit-public-api'),
      bundlePath: 'public-api-worker.js',
      compatibilityDate: envOrDefault('PUBLIC_API_COMPATIBILITY_DATE', '2024-09-23'),
      plainTextEnv: {
        ENVIRONMENT: envOrDefault('PUBLIC_API_ENVIRONMENT', 'production'),
        GOOGLE_CLIENT_ID: requireEnv('GOOGLE_CLIENT_ID'),
        CLOUDFLARE_ACCOUNT_ID: accountId,
        STRIPE_PRO_PRICE_ID: requireEnv('STRIPE_PRO_PRICE_ID'),
        STRIPE_BUSINESS_PRICE_ID: requireEnv('STRIPE_BUSINESS_PRICE_ID'),
        STRIPE_ENTERPRISE_PRICE_ID: requireEnv('STRIPE_ENTERPRISE_PRICE_ID'),
        DOMAIN_NAME: domain,
      },
      kvBindings: {
        USER_REGISTRY: requireEnv('CF_USER_REGISTRY_NAMESPACE_ID'),
        SUBDOMAIN_REGISTRY: requireEnv('CF_SUBDOMAIN_REGISTRY_NAMESPACE_ID'),
        SUBSCRIPTION_REGISTRY: requireEnv('CF_SUBSCRIPTION_REGISTRY_NAMESPACE_ID'),
      },
    });

    const subdomainProxyWorker = this.createWorkerScript('subdomainProxyWorker', {
      accountId,
      scriptName: envOrDefault('SUBDOMAIN_PROXY_WORKER_NAME', 'aglit-subdomain-proxy'),
      bundlePath: 'subdomain-proxy-worker.js',
      compatibilityDate: envOrDefault('SUBDOMAIN_PROXY_COMPATIBILITY_DATE', '2024-09-23'),
      plainTextEnv: {
        ENVIRONMENT: envOrDefault('SUBDOMAIN_PROXY_ENVIRONMENT', 'production'),
        DOMAIN_NAME: domain,
        CLOUDFLARE_ACCOUNT_ID: accountId,
      },
      kvBindings: {
        SUBDOMAIN_REGISTRY: requireEnv('CF_SUBDOMAIN_REGISTRY_NAMESPACE_ID'),
      },
    });

    const remoteChatWorker = this.createWorkerScript('remoteChatWorker', {
      accountId,
      scriptName: envOrDefault('REMOTE_CHAT_WORKER_NAME', 'aglit-remote-chat-proxy'),
      bundlePath: 'remote-chat-proxy-worker.js',
      compatibilityDate: envOrDefault('REMOTE_CHAT_COMPATIBILITY_DATE', '2024-09-23'),
      plainTextEnv: {
        ENVIRONMENT: envOrDefault('REMOTE_CHAT_ENVIRONMENT', 'production'),
        GOOGLE_CLIENT_ID: requireEnv('GOOGLE_CLIENT_ID'),
        DOMAIN_NAME: domain,
      },
      kvBindings: {
        USER_REGISTRY: requireEnv('CF_USER_REGISTRY_NAMESPACE_ID'),
      },
    });

    const publicApiPatterns = [
      `${appHost}/api/users*`,
      `${appHost}/api/subdomains*`,
      `${appHost}/api/subscriptions*`,
    ];

    publicApiPatterns.forEach((pattern, index) => {
      new WorkersRoute(this, `publicApiRoute${index}`, {
        zoneId,
        pattern,
        script: publicApiWorker.scriptName,
      });
    });

    const remoteChatPatterns = [`${appHost}/chat*`, `${appHost}/session/sync*`];
    remoteChatPatterns.forEach((pattern, index) => {
      new WorkersRoute(this, `remoteChatRoute${index}`, {
        zoneId,
        pattern,
        script: remoteChatWorker.scriptName,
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
      plainTextEnv?: Record<string, string | undefined>;
      kvBindings?: Record<string, string | undefined>;
    }
  ): WorkersScript {
    const assetPath = resolveWorkerAsset(options.bundlePath);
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

    Object.entries(options.plainTextEnv ?? {}).forEach(([name, value]) => {
      if (typeof value === 'string' && value.length > 0) {
        bindings.push({ name, type: 'plain_text', text: value });
      }
    });

    Object.entries(options.kvBindings ?? {}).forEach(([name, namespaceId]) => {
      if (typeof namespaceId === 'string' && namespaceId.length > 0) {
        bindings.push({ name, type: 'kv_namespace', namespaceId });
      }
    });

    return new WorkersScript(this, id, {
      accountId: options.accountId,
      scriptName: options.scriptName,
      content,
      compatibilityDate: options.compatibilityDate,
      bindings,
    });
  }
}

const app = new App();
new PublicApiInfraStack(app, 'public-api-infra');
app.synth();
