import { pathToFileURL } from 'node:url';
import type { CheckId } from './manifest.mjs';

const origin = 'https://staging.aglit.ai';

async function readPublic(path: '/health' | '/auth/providers') {
  const response = await fetch(origin + path, {
    method: 'GET',
    credentials: 'omit',
    redirect: 'manual',
    cache: 'no-store',
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(8000),
  });
  if (response.status !== 200 || !/^application\/json(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {
    await response.body?.cancel();
    return { status: response.status, data: null };
  }
  const data: unknown = await response.json();
  return { status: response.status, data };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export async function checkStagingSignupReadiness() {
  const evidence = {
    check: 'staging-signup-readiness' satisfies CheckId,
    origin,
    checkedAt: new Date().toISOString(),
    healthHttp: null as number | null,
    providersHttp: null as number | null,
    sessionStoreReady: false,
    appleAdvertised: false,
    emailAdvertised: false,
    signupAttempted: false,
  };
  try {
    const health = await readPublic('/health');
    evidence.healthHttp = health.status;
    if (!isRecord(health.data) || health.data.environment !== 'staging' || health.data.status !== 'healthy') {
      return { ...evidence, ready: false, failure: 'staging-health' };
    }
    evidence.sessionStoreReady = true;
    const discovery = await readPublic('/auth/providers');
    evidence.providersHttp = discovery.status;
    if (!isRecord(discovery.data) || discovery.data.version !== 1 || !Array.isArray(discovery.data.providers)) {
      return { ...evidence, ready: false, failure: 'provider-discovery' };
    }
    const providers: unknown[] = discovery.data.providers;
    const advertised = (id: string) => providers.some(provider =>
      isRecord(provider) && provider.id === id && provider.protocol === 'native'
    );
    evidence.appleAdvertised = advertised('apple');
    evidence.emailAdvertised = advertised('email');
    const ready = evidence.appleAdvertised && evidence.emailAdvertised;
    return { ...evidence, ready, failure: ready ? null : 'missing-native-provider' };
  } catch {
    return { ...evidence, ready: false, failure: evidence.sessionStoreReady ? 'provider-request' : 'health-request' };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await checkStagingSignupReadiness();
  console.log(JSON.stringify(result, null, 2));
  if (!result.ready) process.exitCode = 1;
}
