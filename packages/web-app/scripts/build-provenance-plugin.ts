import { execFileSync } from 'node:child_process';
import type { Plugin } from 'vite';
import { GENERATED_PUBLIC_API_ROUTE_SPECS } from '../../public-api-client/src/generated-routes';

/** Public build identity only; never serialize operator configuration or env. */
export function buildProvenancePlugin(entry: 'app' | 'website', root: string): Plugin {
  let emailRequests: { url: string; method: string }[] | undefined;
  return {
    name: 'aglit-release-provenance',
    apply: 'build',
    configResolved(config) {
      if (entry !== 'app') return;
      const definedDomain = config.define?.['import.meta.env.VITE_DOMAIN_NAME'];
      const domain = (definedDomain ? JSON.parse(String(definedDomain)) : config.env.VITE_DOMAIN_NAME || 'aglit.ai').trim().toLowerCase();
      const appOrigin = (config.env.VITE_APP_HOST || `https://console.${domain}`).replace(/\/+$/, '');
      const apiBase = (config.env.VITE_PUBLIC_API_BASE_URL || `${appOrigin}/api`).trim().replace(/\/+$/, '');
      // Match normalizePublicApiBaseUrl in the frontend client. These routes
      // target root, so /api (including legacy mounts) is removed, not appended.
      const rootBase = apiBase.replace(/\/(?:api(?:\/(?:users|companies|subscriptions))?|users|companies|subscriptions)$/, '');
      emailRequests = (['/auth/email/request-code', '/auth/email/verify-code'] as const).map(path => {
        const route = GENERATED_PUBLIC_API_ROUTE_SPECS[path];
        if (route.target !== 'root' || route.method !== 'POST' || route.pathTemplate !== path) throw Error('Company email frontend route contract changed.');
        // Retain relative/local build URLs too. Candidate qualification, rather
        // than ordinary development builds, enforces hosted HTTPS eligibility.
        return { url: rootBase + route.pathTemplate, method: route.method };
      });
    },
    generateBundle() {
      const revision = process.env.AGLIT_DEPLOY_SOURCE_REVISION ||
        execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
      if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error('Invalid release source revision');
      this.emitFile({ type: 'asset', fileName: 'release.json', source: JSON.stringify({ version: 1, entry, revision }) + '\n' });
      if (entry === 'app') this.emitFile({ type: 'asset', fileName: 'company-email-contract.json', source: JSON.stringify({ version: 1, sourceCommit: revision, requests: emailRequests, credentials: 'include' }) + '\n' });
    },
  };
}
