#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import {
  constants,
  createHash,
  createPrivateKey,
  createPublicKey,
  randomUUID,
  sign,
} from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

import { copyModelProxyRuntime, copySharedNativeRuntime, verifyBuildManifest } from './deployment-bundle.mjs';
import { expectedDisableFastPriority, promotionSmokeBody } from './promotion-policy.mjs';

const packageJsonPath = new URL('../package.json', import.meta.url).pathname;
const localServerPath = new URL('../dist/src/server.js', import.meta.url).pathname;
const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8'));

const host = process.env.MODEL_PROXY_DEPLOY_HOST;
const user = process.env.MODEL_PROXY_DEPLOY_USER;
const serviceDir =
  process.env.MODEL_PROXY_DEPLOY_SERVICE_DIR;
if (!host || !/^[A-Za-z0-9.-]+$/.test(host) || !user || !/^[A-Za-z0-9._-]+$/.test(user) || !serviceDir || !serviceDir.startsWith('/')) throw Error('Configure the model proxy deployment host, user and absolute service directory');
const launchdLabel = process.env.MODEL_PROXY_DEPLOY_LAUNCHD_LABEL || 'ai.aglit.model-proxy';
const nodeVersion = process.env.MODEL_PROXY_NODE_VERSION || '22.23.2';
const sharedNodeRuntime = process.env.MODEL_PROXY_SHARED_NODE_RUNTIME?.trim() || null;
if (sharedNodeRuntime && !/^\/[A-Za-z0-9/_.-]+$/.test(sharedNodeRuntime)) {
  throw new Error('Shared Node runtime must be a safe absolute directory.');
}
const codexVersion =
  process.env.MODEL_PROXY_CODEX_VERSION ||
  String(packageJson.dependencies?.['@openai/codex'] || '').replace(/^[^\d]*/, '');
const releaseId =
  process.env.MODEL_PROXY_RELEASE_ID ||
  `v${packageJson.version}-${new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, 'Z')}`;

const httpPort = Number(process.env.MODEL_PROXY_PORT || 49280);
const http2Port = Number(process.env.MODEL_PROXY_HTTP2_PORT || 49282);
if (
  ![httpPort, http2Port].every(port => Number.isInteger(port) && port > 0 && port <= 65535) ||
  httpPort === http2Port
) {
  throw new Error('Model proxy listener ports must be distinct valid TCP ports.');
}
const args = process.argv.slice(2);
const newInstanceOnly = args.includes('--new-instance-only');
const verifyProductionOnly = args.includes('--verify-production-only');
if (verifyProductionOnly && args.length !== 1) throw new Error('Read-only verification accepts no deployment arguments.');
const referenceLabel = process.env.MODEL_PROXY_DEPLOY_REFERENCE_LAUNCHD_LABEL || '';
if (referenceLabel && (!/^ai\.aglit\.model-proxy[A-Za-z0-9._-]*$/.test(referenceLabel) || (!newInstanceOnly && !args.includes('--promote-existing') && !verifyProductionOnly))) {
  throw new Error('An existing Mike reference selector is allowed only for isolated candidate deployment.');
}
const sourceCommit = process.env.MODEL_PROXY_SOURCE_COMMIT || process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT || null;
if (sourceCommit !== null && !/^[a-f0-9]{40}$/.test(sourceCommit)) throw new Error('Invalid model proxy source commit.');

const flagValue = name => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : null;
};
const glmTokenFile = flagValue('--glm-token-file');
const glmPort = Number(flagValue('--glm-port') || 4011);
const glmAccount = process.env.CLOUDFLARE_ACCOUNT_ID || '8ccd8a0c0c37fbe50594937c55680004';
const shellQuote = value => "'" + String(value).replace(/'/g, "'\\''") + "'";
if (glmTokenFile) {
  if (
    !newInstanceOnly ||
    !/^\/[A-Za-z0-9/_.-]+$/.test(serviceDir) ||
    !/^[a-zA-Z0-9.-]+$/.test(launchdLabel) ||
    !Number.isInteger(glmPort) ||
    glmPort < 1024 ||
    glmPort > 65535 ||
    [httpPort, http2Port].includes(glmPort) ||
    !/^[a-f0-9]{32}$/i.test(glmAccount)
  ) {
    throw new Error(
      'GLM provisioning requires --new-instance-only, safe host paths, and a distinct private listener.'
    );
  }
  const stat = statSync(glmTokenFile);
  if (!stat.isFile() || (stat.mode & 0o077) !== 0 || !readFileSync(glmTokenFile, 'utf8').trim()) {
    throw new Error('GLM token file must be nonempty and owner-only.');
  }
}

const trustedKeyFile =
  flagValue('--trusted-worker-public-key-file') ||
  process.env.MODEL_PROXY_TRUSTED_WORKER_PUBLIC_KEY_FILE ||
  null;
const trustedKeyInline =
  flagValue('--trusted-worker-public-key') ||
  process.env.MODEL_PROXY_TRUSTED_WORKER_PUBLIC_KEY ||
  null;

if (!existsSync(localServerPath)) {
  console.error(`Missing built server at ${localServerPath}. Run pnpm run build first.`);
  process.exit(1);
}
if (!codexVersion) {
  console.error('Unable to resolve @openai/codex version from package.json.');
  process.exit(1);
}

const trustedKey = trustedKeyFile
  ? readFileSync(trustedKeyFile, 'utf8').trim()
  : trustedKeyInline?.trim() || null;
const codexHomes = process.env.MODEL_PROXY_CODEX_HOMES?.trim() || null;
const codexAccountHomesJson = process.env.MODEL_PROXY_CODEX_ACCOUNT_HOMES_JSON?.trim() || null;
const codexAccountPoolsJson = process.env.MODEL_PROXY_CODEX_ACCOUNT_POOLS_JSON?.trim() || null;
const teamPoolIds = process.env.MODEL_PROXY_TEAM_POOL_IDS?.trim() || null;
const teamUsagePath = process.env.MODEL_PROXY_TEAM_USAGE_PATH?.trim() || null;
if (teamPoolIds && !/^[a-z0-9][a-z0-9._-]{0,63}(,[a-z0-9][a-z0-9._-]{0,63})*$/.test(teamPoolIds))
  throw new Error('MODEL_PROXY_TEAM_POOL_IDS must be a comma-separated list of pool ids.');
if (teamUsagePath && !/^\/[A-Za-z0-9._/-]+$/.test(teamUsagePath))
  throw new Error('MODEL_PROXY_TEAM_USAGE_PATH must be an absolute path.');
const normalizedTrustedKey = trustedKey
  ? trustedKey.includes('BEGIN PUBLIC KEY')
    ? trustedKey
        .replace(/-----BEGIN PUBLIC KEY-----/g, '')
        .replace(/-----END PUBLIC KEY-----/g, '')
        .replace(/\s/g, '')
    : trustedKey.replace(/\s/g, '')
  : null;
const expectedFingerprint = normalizedTrustedKey
  ? createHash('sha256').update(Buffer.from(normalizedTrustedKey, 'base64')).digest('hex')
  : null;
const retryAfterQuotaRotation =
  flagValue('--retry-after-quota-rotation') ||
  process.env.MODEL_PROXY_CODEX_RETRY_AFTER_QUOTA_ROTATION ||
  '1';
const disableFastPriorityServiceTier =
  flagValue('--disable-fast-priority-service-tier') ||
  process.env.MODEL_PROXY_CODEX_DISABLE_FAST_PRIORITY_SERVICE_TIER ||
  null;
const responsesStatefulRewrite =
  flagValue('--responses-stateful-rewrite') ||
  process.env.MODEL_PROXY_RESPONSES_STATEFUL_REWRITE ||
  null;
const responsesCompactThresholdTokens =
  flagValue('--responses-compact-threshold-tokens') ||
  process.env.MODEL_PROXY_CODEX_RESPONSES_COMPACT_THRESHOLD_TOKENS ||
  null;
const forceReasoningEffort =
  flagValue('--force-reasoning-effort') ||
  process.env.MODEL_PROXY_CODEX_FORCE_REASONING_EFFORT ||
  null;
const remote = `${user}@${host}`;
const sshBaseCommand = verifyProductionOnly ? ['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10'] : process.env.SSHPASS ? ['sshpass', '-e', 'ssh'] : ['ssh'];
const scpBaseCommand = process.env.SSHPASS ? ['sshpass', '-e', 'scp'] : ['scp'];

const run = (command, commandArgs, options = {}) => {
  const result = spawnSync(command, commandArgs, {
    input: options.input,
    stdio: options.capture || options.input ? ['pipe', 'pipe', 'pipe'] : 'inherit',
    encoding: 'utf8',
    env: process.env,
    ...(verifyProductionOnly ? { timeout: 45000 } : {}),
  });
  if (result.status !== 0) {
    if (verifyProductionOnly) { console.error('Read-only model native inspection failed or exceeded its 45-second budget.'); process.exit(1); }
    if (result.stdout) process.stderr.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    process.exit(result.status ?? 1);
  }
  return result.stdout || '';
};

const ssh = (remoteCommand, options) =>
  run(sshBaseCommand[0], [...sshBaseCommand.slice(1), remote, remoteCommand], options);
const scp = (...scpArgs) => run(scpBaseCommand[0], [...scpBaseCommand.slice(1), ...scpArgs]);

// Promotion changes the existing connector's origin, never its process or an old model process.
if (args.includes('--promote-existing') || verifyProductionOnly) {
  const built = verifyBuildManifest(new URL('../../../', import.meta.url).pathname, sourceCommit);
  ssh('python3 - ' + shellQuote(serviceDir), {
    capture: true,
    input: `import hashlib,json,os,sys
root=os.path.join(sys.argv[1],'current')
expected=${JSON.stringify(built)}
with open(os.path.join(root,'release-manifest.json')) as f: manifest=json.load(f)
if manifest.get('sourceCommit')!=expected['sourceCommit']: raise RuntimeError('Candidate source differs')
if ${verifyProductionOnly ? 'True' : 'False'} and manifest.get('releaseId')!=${JSON.stringify(releaseId)}: raise RuntimeError('Saved production release identity differs')
for name,digest in expected['files'].items():
 if name.startswith('shared-native/'):
  name='node_modules/@aglit-ai/host-setup-shared/dist/native/'+name[len('shared-native/'):]
 elif name.startswith('shared-built-contracts/'):
  name='node_modules/@aglit-ai/host-setup-shared/dist/contracts/'+name[len('shared-built-contracts/'):]
 elif name.startswith('shared-contracts/'):
  name='node_modules/@aglit-ai/host-setup-shared/src/contracts/'+name[len('shared-contracts/'):]
 elif name.startswith('runtime-policy/'):
  name='node_modules/@aglit-ai/runtime-api/'+name[len('runtime-policy/'):]
 with open(os.path.join(root,name),'rb') as f: actual=hashlib.sha256(f.read()).hexdigest()
 if actual!=digest: raise RuntimeError('Candidate compiled runtime differs')
`,
  });

  const expectedDisableFast = expectedDisableFastPriority(disableFastPriorityServiceTier);
  const smokeBody = promotionSmokeBody(
    flagValue('--smoke-model') || process.env.MODEL_PROXY_SMOKE_MODEL || 'gpt-6-sol',
    flagValue('--smoke-reasoning-effort') ||
      process.env.MODEL_PROXY_SMOKE_REASONING_EFFORT ||
      'medium'
  );
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const tunnelId = process.env.MODEL_PROXY_CLOUDFLARE_TUNNEL_ID;
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const privateKeyValue = process.env.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY;
  const hostname = process.env.MODEL_PROXY_PUBLIC_HOSTNAME || 'models.aglit.ai';
  if (!accountId || !tunnelId || !token || !privateKeyValue) {
    throw new Error(
      'Promotion requires the account, tunnel, deployment token, and existing worker signer.'
    );
  }
  if (verifyProductionOnly && (!smokeBody.model.startsWith('gpt-') || codexVersion !== String(packageJson.dependencies['@openai/codex']).replace(/^[^\d]*/, ''))) throw new Error('Read-only verification requires pinned native Codex discovery.');
  const decoded = Buffer.from(privateKeyValue, 'base64');
  const privateKey = createPrivateKey(
    decoded.toString().includes('BEGIN') ? decoded : { key: decoded, format: 'der', type: 'pkcs8' }
  );
  const fingerprint = createHash('sha256')
    .update(createPublicKey(privateKey).export({ format: 'der', type: 'spki' }))
    .digest('hex');
  const candidate = `http://${host}:${httpPort}`;
  const health = await fetch(`${candidate}/health`, { signal: AbortSignal.timeout(10_000) }).then(
    r => r.json()
  );
  const expectedGrokPoolSize = Number(process.env.MODEL_PROXY_EXPECTED_GROK_HOME_POOL_SIZE || health.grokHomePoolSize);
  const expectedPoolSizeValue = process.env.MODEL_PROXY_EXPECTED_CODEX_HOME_POOL_SIZE;
  const expectedPoolSize = expectedPoolSizeValue ? Number(expectedPoolSizeValue) : null;
  if (expectedPoolSize !== null && (!Number.isInteger(expectedPoolSize) || expectedPoolSize < 1)) {
    throw new Error('MODEL_PROXY_EXPECTED_CODEX_HOME_POOL_SIZE must be a positive integer.');
  }
  if (
    !health.ok ||
    health.sourceCommit !== sourceCommit ||
    health.trustedWorkerPublicKeyFingerprint !== fingerprint ||
    health.codexDisableFastPriorityServiceTier !== expectedDisableFast ||
    health.codexForceReasoningEffort !== null
  ) {
    throw new Error('Candidate health, signer, or configured speed/task-reasoning policy failed.');
  }
  if (verifyProductionOnly && args.length !== 1) throw new Error('Read-only verification accepts no deployment arguments.');
  if (health.grokHomePoolSize !== expectedGrokPoolSize) throw new Error('Candidate Grok account pool differs.');
  if (expectedPoolSize !== null && health.codexHomePoolSize !== expectedPoolSize) {
    throw new Error(
      `Candidate Codex home pool has ${health.codexHomePoolSize} homes; promotion expected ${expectedPoolSize}.`
    );
  }
  // Agle serves enrolled teams only. Qualify its named pool with a distinct release
  // identity so accounting can distinguish operator probes from device traffic.
  const teamProbe = host === '127.0.0.1' && user === 'allen' && process.env.MODEL_PROXY_BIND_LOOPBACK === '1';
  let grant;
  if (teamProbe) {
    const teamId = '7bb635b1-3c9f-4a45-b082-02e3a63fbda8';
    const reader = new URL('../../public-api/scripts/grant-team-model-pool.mjs', import.meta.url);
    const result = spawnSync(process.execPath, [reader.pathname, '--team-id', teamId, '--show'], { encoding: 'utf8', timeout: 20000 });
    if (result.status !== 0) throw Error('Cannot read the Production Demo grant for release verification.');
    grant = JSON.parse(result.stdout).record;
    if (!grant?.enabled || grant.teamId !== teamId || grant.poolId !== 'demo-team' || grant.poolDeviceId ||
        !Array.isArray(grant.models) || !grant.models.includes(smokeBody.model) ||
        !Number.isSafeInteger(grant.dailyTokenLimit) || grant.dailyTokenLimit < 1)
      throw Error('The Production Demo grant does not authorize this release probe.');
  }
  const { buildCanonicalDispatch } = await import('../dist/src/local-model-dispatch-contract.js');
  const probeHeaders = (method, path, body) => {
    const timestamp = new Date().toISOString(), nonce = randomUUID();
    const bodySha256 = createHash('sha256').update(body).digest('hex');
    const workerId = teamProbe ? 'agle-release' : 'mike';
    const scope = grant ? { teamId: grant.teamId, teamPoolId: grant.poolId, teamDeviceId: 'agle-release-verifier',
      teamDailyTokenLimit: grant.dailyTokenLimit } : {};
    const canonical = buildCanonicalDispatch({ method, path, timestamp, nonce, workerId, bodySha256, ...scope });
    return {
      'x-aglit-worker-id': workerId, 'x-aglit-dispatch-id': randomUUID(),
      'x-aglit-request-timestamp': timestamp, 'x-aglit-request-nonce': nonce,
      'x-aglit-body-sha256': bodySha256, 'x-aglit-signature-version': grant ? 'team-v1' : 'v1',
      'x-aglit-signature-algorithm': 'RSA-SHA256',
      'x-aglit-request-signature': sign('RSA-SHA256', Buffer.from(canonical), { key: privateKey, padding: constants.RSA_PKCS1_PADDING }).toString('base64url'),
      ...(grant ? { 'x-aglit-team-id': grant.teamId, 'x-aglit-model-account-pool-id': grant.poolId,
        'x-aglit-team-device-id': scope.teamDeviceId, 'x-aglit-team-daily-token-limit': String(grant.dailyTokenLimit) } : {}),
    };
  };
  const verifyResponse = async baseUrl => {
    const requestPath = '/v1/responses';
    const body = JSON.stringify(smokeBody);
    const response = await fetch(`${baseUrl}${requestPath}`, {
      method: 'POST', body, signal: AbortSignal.timeout(90_000), redirect: 'error',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', ...probeHeaders('POST', requestPath, body) },
    });
    if (!response.ok) throw new Error(`Signed model response failed (${response.status}).`);
    let pending = '',
      output = '',
      completed = false;
    for await (const chunk of response.body) {
      pending += Buffer.from(chunk).toString();
      let end;
      while ((end = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, end);
        pending = pending.slice(end + 1);
        if (!line.startsWith('data: ') || line.slice(6).trim() === '[DONE]') continue;
        const event = JSON.parse(line.slice(6));
        if (event.type === 'response.output_text.delta') output += event.delta || '';
        if (['error', 'response.failed', 'response.incomplete'].includes(event.type))
          throw new Error(`Model stream failed (${event.type}).`);
        if (event.type === 'response.completed') completed = event.response?.status === 'completed';
      }
    }
    if (!completed || !/^ok[.!]?$/i.test(output.trim()))
      throw new Error('Model response did not complete correctly.');
  };
  const signedModelsGet = async (baseUrl, requestPath) => {
    const response = await fetch(baseUrl + requestPath, {
      signal: AbortSignal.timeout(15000), redirect: 'error',
      headers: { Accept: 'application/json', ...probeHeaders('GET', requestPath, '') },
    });
    if (!response.ok) throw new Error(`Signed model discovery failed (${response.status}).`);
    let bytes = 0; const chunks = [];
    for await (const chunk of response.body) {
      bytes += chunk.length; if (bytes > 1024 * 1024) throw new Error('Model discovery exceeded its response bound.');
      chunks.push(Buffer.from(chunk));
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  };
  const verifyDiscovery = async baseUrl => {
    // Sign and forward the exact native path INCLUDING the installed CLI query.
    const native = await signedModelsGet(baseUrl, '/backend-api/codex/models?client_version=' + encodeURIComponent(codexVersion));
    const ids = Array.isArray(native.models) ? native.models.map(m => m?.slug || m?.id || m?.model).filter(id => typeof id === 'string') : [];
    if (!Array.isArray(native.models) || native.object === 'list' || !ids.some(id => id.startsWith('gpt-')) || smokeBody.model.startsWith('gpt-') && !ids.includes(smokeBody.model)) {
      throw new Error('Native Codex discovery did not return the active GPT model array.');
    }
    const generic = await signedModelsGet(baseUrl, '/v1/models');
    if (generic.object !== 'list' || !Array.isArray(generic.data) || Array.isArray(generic.models)) throw new Error('Generic model discovery envelope changed.');
  };
  const unsigned = await fetch(`${candidate}/v1/responses`, {
    method: 'POST',
    body: '{}',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(10_000),
    redirect: 'error',
  });
  if (![401, 403].includes(unsigned.status))
    throw new Error('Candidate accepted an unsigned model request.');
  await verifyDiscovery(candidate);
  await verifyResponse(candidate);
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/cfd_tunnel/${tunnelId}/configurations`;
  const tunnelRequest = async config => {
    if (verifyProductionOnly && args.length !== 1) throw new Error('Read-only verification accepts no deployment arguments.');
    const response = await fetch(endpoint, {
      method: config ? 'PUT' : 'GET',
      signal: AbortSignal.timeout(30_000),
      redirect: 'error',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      ...(config ? { body: JSON.stringify({ config }) } : {}),
    });
    const data = await response.json();
    if (!response.ok || !data.success)
      throw new Error(`Tunnel configuration request failed (${response.status}).`);
    return data.result.config;
  };
  const before = await tunnelRequest();
  const origin = `http://127.0.0.1:${httpPort}`;
  const verifyPublic = async () => {
    let publicReady = false;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const response = await fetch(`https://${hostname}/health`, {
        signal: AbortSignal.timeout(5000), redirect: 'error',
      });
      const status = response.ok ? await response.json() : null;
      if (status?.ok && status.sourceCommit === sourceCommit && status.grokHomePoolSize === expectedGrokPoolSize &&
          (expectedPoolSize === null || status.codexHomePoolSize === expectedPoolSize) && status.codexDisableFastPriorityServiceTier === expectedDisableFast &&
          status.codexForceReasoningEffort === null && status.trustedWorkerPublicKeyFingerprint === fingerprint && (!verifyProductionOnly || status.backend === 'codex')) {
        publicReady = true; break;
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    if (!publicReady) throw new Error('Public model origin did not converge to the verified candidate policy.');
    await verifyDiscovery(`https://${hostname}`);
    await verifyResponse(`https://${hostname}`);
  };
  if (verifyProductionOnly) {
    const routes = before.ingress?.filter(route => route.hostname === hostname);
    if (routes?.length !== 1 || routes[0].service !== origin) throw new Error('Public model route is not the saved serving release; verification cannot promote it.');
    await verifyPublic();
    if (JSON.stringify(await tunnelRequest()) !== JSON.stringify(before)) throw new Error('Model tunnel configuration changed during verification.');
    console.log(JSON.stringify({ verified: true, sourceCommit, hostname, signedResponseVerified: true, nativeCodexDiscoveryVerified: true, genericModelsVerified: true }));
    process.exit(0);
  }
  const next = structuredClone(before);
  const routes = next.ingress.filter(route => route.hostname === hostname);
  if (routes.length !== 1) throw new Error('Expected exactly one model tunnel route.');
  const routingChanged = routes[0].service !== origin;
  routes[0].service = origin;
  if (routingChanged) await tunnelRequest(next);
  try {
    const after = await tunnelRequest();
    if (after.ingress.find(route => route.hostname === hostname)?.service !== origin)
      throw new Error('Tunnel did not retain the candidate origin.');
    await verifyPublic();
  } catch (error) {
    // Restore routing only. Both model processes and the connector remain alive.
    if (routingChanged) await tunnelRequest(before);
    throw error;
  }
  console.log(
    JSON.stringify({
      promoted: true,
      sourceCommit,
      hostname,
      origin,
      signedResponseVerified: true,
      nativeCodexDiscoveryVerified: true,
      genericModelsVerified: true,
      previousProcessesPreserved: true,
      directHttp2ClientsUnchanged: true,
    })
  );
  process.exit(0);
}

if (!newInstanceOnly && !args.includes('--allow-disruptive-cutover')) {
  throw new Error(
    'Use --new-instance-only and promote the verified candidate. In-place replacement requires --allow-disruptive-cutover.'
  );
}

const tempRoot = mkdtempSync(join(tmpdir(), 'aglit-model-proxy-deploy-'));
const bundleRoot = join(tempRoot, releaseId);
const bundlePath = join(tempRoot, `${releaseId}.tar.gz`);

try {
  run('mkdir', ['-p', join(bundleRoot, 'src')]);
  verifyBuildManifest(new URL('../../../', import.meta.url).pathname, sourceCommit);
  copyModelProxyRuntime(dirname(localServerPath), join(bundleRoot, 'src'));
  copySharedNativeRuntime(new URL('../../../', import.meta.url).pathname, bundleRoot);
  if (glmTokenFile) {
    run('mkdir', ['-p', join(bundleRoot, 'scripts', 'tools')]);
    run('cp', [
      new URL('./provision-glm-sidecar.mjs', import.meta.url).pathname,
      join(bundleRoot, 'scripts', 'provision-glm-sidecar.mjs'),
    ]);
    for (const name of ['codex-cloudflare-glm.mjs', 'codex_cloudflare_glm_auth.py']) {
      run('cp', [
        new URL(`../../../scripts/tools/${name}`, import.meta.url).pathname,
        join(bundleRoot, 'scripts', 'tools', name),
      ]);
    }
  }
  writeFileSync(
    join(bundleRoot, 'package.json'),
    JSON.stringify(
      {
        private: true,
        type: 'module',
        dependencies: {
          '@openai/codex': codexVersion,
          undici: packageJson.dependencies.undici,
          '@aglit-ai/host-setup-shared': 'file:./dependencies/host-setup-shared',
          '@aglit-ai/runtime-api': 'file:./dependencies/runtime-api',
        },
      },
      null,
      2
    )
  );
  writeFileSync(
    join(bundleRoot, 'release-manifest.json'),
    JSON.stringify(
      {
        name: packageJson.name,
        version: packageJson.version,
        releaseId,
        sourceCommit,
        serverSha256: createHash('sha256').update(readFileSync(localServerPath)).digest('hex'),
        nodeVersion,
        codexVersion,
        builtAt: new Date().toISOString(),
        gracefulDrain: true,
        cleanupInstallHelperSha256: createHash('sha256').update(readFileSync(new URL('./cleanup-install-cache.mjs', import.meta.url))).digest('hex'),
        previousLaunchdLabel: referenceLabel || null,
      },
      null,
      2
    )
  );
  if (normalizedTrustedKey) {
    writeFileSync(join(bundleRoot, 'trusted-worker-public-key.b64'), normalizedTrustedKey);
  }
  run('tar', ['-czf', bundlePath, '-C', tempRoot, releaseId]);

  console.log(`[model-proxy deploy] target=${remote}`);
  console.log(`[model-proxy deploy] release=${releaseId}`);
  console.log(`[model-proxy deploy] node=${nodeVersion}`);
  console.log(`[model-proxy deploy] codex=${codexVersion}`);
  console.log(`[model-proxy deploy] serviceDir=${serviceDir}`);

  if (newInstanceOnly) {
    // Check before uploading or changing any live release. A separate label, directory,
    // and both free listeners are required for a parallel candidate deployment.
    const quote = value => "'" + String(value).replace(/'/g, "'\\''") + "'";
    ssh(
      `bash -s -- ${quote(serviceDir)} ${quote(launchdLabel)} ${httpPort} ${http2Port} ${glmTokenFile ? glmPort : httpPort}`,
      {
        input: String.raw`set -eu
if [ -e "$1/current" ] || launchctl print "gui/$(id -u)/$2" >/dev/null 2>&1; then
  echo "Parallel deployment requires an unused service directory and launchd label" >&2
  exit 1
fi
for port in "$3" "$4" "$5"; do
  if /usr/sbin/lsof -nP -iTCP:"$port" -sTCP:LISTEN -t >/dev/null 2>&1; then
    echo "Parallel deployment listener $port is already occupied" >&2
    exit 1
  fi
done
`,
      }
    );
  }
  ssh(`mkdir -p ${JSON.stringify(serviceDir)}/uploads ${JSON.stringify(serviceDir)}/releases`);
  scp(bundlePath, `${remote}:${serviceDir}/uploads/${basename(bundlePath)}`);
  if (glmTokenFile) {
    const secretDir = `${serviceDir}/runtime/glm`;
    ssh(`umask 077; mkdir -p ${shellQuote(secretDir)}; chmod 700 ${shellQuote(secretDir)}`);
    scp(glmTokenFile, `${remote}:${secretDir}/cloudflare-token`);
    ssh(`chmod 600 ${shellQuote(`${secretDir}/cloudflare-token`)}`);
  }

  const cleanupHelperBase64 = readFileSync(
    new URL('./cleanup-install-cache.mjs', import.meta.url)
  ).toString('base64');
  const remoteScript = String.raw`
set -euo pipefail
SERVICE_DIR="$1"
RELEASE_ID="$2"
ARCHIVE_NAME="$3"
NODE_VERSION="$4"
LAUNCHD_LABEL="$5"
HTTP_PORT="$6"
HTTP2_PORT="$7"
GLM_PORT="$8"
GLM_ACCOUNT="$9"

truncate_if_large() {
  path="$1"
  max_bytes="$2"
  if [ ! -f "$path" ]; then
    return 0
  fi
  size="$(stat -f %z "$path" 2>/dev/null || echo 0)"
  case "$size" in
    ''|*[!0-9]*) size=0 ;;
  esac
  if [ "$size" -gt "$max_bytes" ]; then
    : > "$path" || true
    echo "[model-proxy deploy] truncated oversized log: $path ($size bytes)" >&2
  fi
}

cleanup_host_pressure() {
  mkdir -p "$SERVICE_DIR/logs" "$SERVICE_DIR/uploads" "$SERVICE_DIR/releases"

  truncate_if_large "$SERVICE_DIR/logs/service.log" 52428800
  truncate_if_large "$SERVICE_DIR/logs/service.err.log" 10485760

  find "$SERVICE_DIR/uploads" -type f -name '*.tar.gz' -mtime +2 -delete 2>/dev/null || true


}

mkdir -p "$SERVICE_DIR/releases" "$SERVICE_DIR/runtimes" "$SERVICE_DIR/runtime/responses-transport-cache" "$HOME/Library/LaunchAgents"
cleanup_host_pressure
cd "$SERVICE_DIR"
rm -rf "releases/$RELEASE_ID"
tar -xzf "uploads/$ARCHIVE_NAME" -C releases

machine="$(uname -m)"
case "$machine" in
  arm64) node_platform="darwin-arm64" ;;
  x86_64) node_platform="darwin-x64" ;;
  *) echo "Unsupported macOS architecture: $machine" >&2; exit 1 ;;
esac

node_dir="$SERVICE_DIR/runtimes/node-v$NODE_VERSION-$node_platform"
shared_node_runtime=${JSON.stringify(sharedNodeRuntime || '')}
if [ -n "$shared_node_runtime" ]; then
  node_dir="$shared_node_runtime"
  if [ ! -x "$node_dir/bin/node" ] || [ ! -x "$node_dir/bin/npm" ] || [ "$("$node_dir/bin/node" --version)" != "v$NODE_VERSION" ]; then
    echo "Shared Node runtime does not match the required version; refusing to replace it." >&2
    exit 1
  fi
fi
node_bin="$node_dir/bin/node"
npm_bin="$node_dir/bin/npm"
if [ ! -x "$node_bin" ] || [ ! -x "$npm_bin" ] || [ "$("$node_bin" --version)" != "v$NODE_VERSION" ]; then
  rm -rf "$node_dir" "$SERVICE_DIR/runtimes/node-v$NODE_VERSION-$node_platform.tar.gz"
  curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-$node_platform.tar.gz" \
    -o "$SERVICE_DIR/runtimes/node-v$NODE_VERSION-$node_platform.tar.gz"
  tar -xzf "$SERVICE_DIR/runtimes/node-v$NODE_VERSION-$node_platform.tar.gz" -C "$SERVICE_DIR/runtimes"
fi

mkdir -p "$SERVICE_DIR/scripts"
printf '%s' '${cleanupHelperBase64}' | base64 -D > "$SERVICE_DIR/scripts/cleanup-install-cache.mjs"
"$node_bin" "$SERVICE_DIR/scripts/cleanup-install-cache.mjs" "$SERVICE_DIR" --apply

release_dir="$SERVICE_DIR/releases/$RELEASE_ID"
cd "$release_dir"
export PATH="$node_dir/bin:$release_dir/node_modules/.bin:$PATH"
"$npm_bin" install --omit=dev --no-audit --no-fund
codex_bin="$release_dir/node_modules/.bin/codex"
if [ ! -x "$codex_bin" ]; then
  echo "Codex binary missing after install: $codex_bin" >&2
  exit 1
fi

plist="$HOME/Library/LaunchAgents/$LAUNCHD_LABEL.plist"
previous_current="$(readlink "$SERVICE_DIR/current" 2>/dev/null || true)"
plist_backup=""
if [ -f "$plist" ]; then
  plist_backup="$(mktemp)"
  cp "$plist" "$plist_backup"
fi
ln -sfn "$release_dir" "$SERVICE_DIR/current"
configuration_plist="$plist"
reference_label=${JSON.stringify(referenceLabel)}
if [ -n "$reference_label" ]; then
  configuration_plist="$HOME/Library/LaunchAgents/$reference_label.plist"
  if [ ! -f "$configuration_plist" ] || [ -L "$configuration_plist" ] || [ "$(stat -f %u "$configuration_plist")" != "$(id -u)" ]; then
    echo "Original Mike service configuration unavailable" >&2
    exit 1
  fi
fi
configured_codex_homes=${JSON.stringify(codexHomes || '')}
if [ -z "$configured_codex_homes" ] && [ -f "$configuration_plist" ]; then
  configured_codex_homes="$(/usr/libexec/PlistBuddy -c 'Print :EnvironmentVariables:MODEL_PROXY_CODEX_HOMES' "$configuration_plist" 2>/dev/null || true)"
fi
configured_codex_account_homes_json=${JSON.stringify(codexAccountHomesJson || '')}
if [ -z "$configured_codex_account_homes_json" ] && [ -f "$configuration_plist" ]; then
  configured_codex_account_homes_json="$(/usr/libexec/PlistBuddy -c 'Print :EnvironmentVariables:MODEL_PROXY_CODEX_ACCOUNT_HOMES_JSON' "$configuration_plist" 2>/dev/null || true)"
fi
configured_codex_account_pools_json=${JSON.stringify(codexAccountPoolsJson || '')}
if [ -z "$configured_codex_account_pools_json" ] && [ -f "$configuration_plist" ]; then
  configured_codex_account_pools_json="$(/usr/libexec/PlistBuddy -c 'Print :EnvironmentVariables:MODEL_PROXY_CODEX_ACCOUNT_POOLS_JSON' "$configuration_plist" 2>/dev/null || true)"
fi
configured_team_pool_ids=${JSON.stringify(teamPoolIds || '')}
if [ -z "$configured_team_pool_ids" ] && [ -f "$configuration_plist" ]; then
  configured_team_pool_ids="$(/usr/libexec/PlistBuddy -c 'Print :EnvironmentVariables:MODEL_PROXY_TEAM_POOL_IDS' "$configuration_plist" 2>/dev/null || true)"
fi
configured_team_usage_path=${JSON.stringify(teamUsagePath || '')}
configured_team_grok_homes_json=""
if [ -f "$configuration_plist" ] && [ ! -L "$configuration_plist" ] && [ "$(stat -f %u "$configuration_plist")" = "$(id -u)" ]; then
  configured_team_grok_homes_json="$(/usr/libexec/PlistBuddy -c "Print :EnvironmentVariables:MODEL_PROXY_TEAM_GROK_HOMES_JSON" "$configuration_plist" 2>/dev/null || true)"
fi
if [ -z "$configured_team_usage_path" ] && [ -f "$configuration_plist" ]; then
  configured_team_usage_path="$(/usr/libexec/PlistBuddy -c 'Print :EnvironmentVariables:MODEL_PROXY_TEAM_USAGE_PATH' "$configuration_plist" 2>/dev/null || true)"
fi
configured_retry_after_quota_rotation=${JSON.stringify(retryAfterQuotaRotation || '')}
if [ -z "$configured_retry_after_quota_rotation" ] && [ -f "$configuration_plist" ]; then
  configured_retry_after_quota_rotation="$(/usr/libexec/PlistBuddy -c 'Print :EnvironmentVariables:MODEL_PROXY_CODEX_RETRY_AFTER_QUOTA_ROTATION' "$configuration_plist" 2>/dev/null || true)"
fi
# Normal deployments allow fast speed and preserve explicit task reasoning.
configured_disable_fast_priority_service_tier=${JSON.stringify(
    disableFastPriorityServiceTier === null ? '0' : disableFastPriorityServiceTier
  )}
configured_responses_stateful_rewrite=${JSON.stringify(
    responsesStatefulRewrite === null ? '0' : responsesStatefulRewrite
  )}
configured_responses_compact_threshold_tokens=${JSON.stringify(
    responsesCompactThresholdTokens || ''
  )}
configured_force_reasoning_effort=${JSON.stringify(forceReasoningEffort || 'none')}
configured_trusted_worker_public_key=""
if [ -f "$release_dir/trusted-worker-public-key.b64" ]; then
  configured_trusted_worker_public_key="$(cat "$release_dir/trusted-worker-public-key.b64")"
elif [ -f "$configuration_plist" ]; then
  configured_trusted_worker_public_key="$(/usr/libexec/PlistBuddy -c 'Print :EnvironmentVariables:MODEL_PROXY_TRUSTED_WORKER_PUBLIC_KEY' "$configuration_plist" 2>/dev/null || true)"
fi
configured_glm_fallback_base_url=""
configured_glm_fallback_api_key_file=""
configured_glm_fallback_spend_path=""
configured_glm_fallback_spend_limit_usd=""
if [ "$GLM_PORT" = "0" ] && [ -f "$configuration_plist" ]; then
  configured_glm_fallback_base_url="$(/usr/libexec/PlistBuddy -c 'Print :EnvironmentVariables:MODEL_PROXY_GLM_FALLBACK_BASE_URL' "$configuration_plist" 2>/dev/null || true)"
  configured_glm_fallback_api_key_file="$(/usr/libexec/PlistBuddy -c 'Print :EnvironmentVariables:MODEL_PROXY_GLM_FALLBACK_API_KEY_FILE' "$configuration_plist" 2>/dev/null || true)"
  configured_glm_fallback_spend_path="$(/usr/libexec/PlistBuddy -c 'Print :EnvironmentVariables:MODEL_PROXY_GLM_FALLBACK_SPEND_PATH' "$configuration_plist" 2>/dev/null || true)"
  configured_glm_fallback_spend_limit_usd="$(/usr/libexec/PlistBuddy -c 'Print :EnvironmentVariables:MODEL_PROXY_GLM_FALLBACK_SPEND_LIMIT_USD' "$configuration_plist" 2>/dev/null || true)"
fi
cat > "$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$LAUNCHD_LABEL</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>WorkingDirectory</key>
  <string>$SERVICE_DIR/current</string>
  <key>ProgramArguments</key>
  <array>
    <string>$node_bin</string>
    <string>$SERVICE_DIR/current/src/server.js</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>MODEL_PROXY_SOURCE_COMMIT</key>
    <string>${sourceCommit}</string>
    <key>MODEL_PROXY_BACKEND</key>
    <string>codex</string>
    <key>MODEL_PROXY_CODEX_CLI_PATH</key>
    <string>$codex_bin</string>
    <key>MODEL_PROXY_CODEX_EXTRA_PATH</key>
    <string>$node_dir/bin:$release_dir/node_modules/.bin:$HOME/.local/bin</string>
    <key>MODEL_PROXY_CODEX_HOME</key>
    <string>${process.env.MODEL_PROXY_CODEX_HOME || '/Users/aglit/.codex'}</string>
    ${process.env.MODEL_PROXY_BIND_LOOPBACK === '1' && user === 'allen' && host === '127.0.0.1' ? '<key>MODEL_PROXY_TEAM_PROVIDER_BINDINGS_FILE</key><string>/Users/allen/aglit-model-proxy-service/team-provider-bindings.json</string>' : ''}
    <key>MODEL_PROXY_GROK_HOME</key>
    <string>${process.env.MODEL_PROXY_GROK_HOME || '/Users/aglit/grok-shiki'}</string>
    <key>MODEL_PROXY_GROK_HOMES</key>
    <string>${process.env.MODEL_PROXY_GROK_HOMES || '/Users/aglit/grok-shiki:/Users/aglit/.grok'}</string>
PLIST
if [ -n "$configured_codex_homes" ]; then
  printf '    <key>MODEL_PROXY_CODEX_HOMES</key>\n' >> "$plist"
  printf '    <string>%s</string>\n' "$configured_codex_homes" >> "$plist"
fi
if [ -n "$configured_codex_account_homes_json" ]; then
  printf '    <key>MODEL_PROXY_CODEX_ACCOUNT_HOMES_JSON</key>\n' >> "$plist"
  printf '    <string>%s</string>\n' "$configured_codex_account_homes_json" >> "$plist"
fi
if [ -n "$configured_codex_account_pools_json" ]; then
  printf '    <key>MODEL_PROXY_CODEX_ACCOUNT_POOLS_JSON</key>\n' >> "$plist"
  printf '    <string>%s</string>\n' "$configured_codex_account_pools_json" >> "$plist"
fi
if [ -n "$configured_team_pool_ids" ]; then
  printf '    <key>MODEL_PROXY_TEAM_POOL_IDS</key>\n' >> "$plist"
  printf '    <string>%s</string>\n' "$configured_team_pool_ids" >> "$plist"
fi
if [ -n "$configured_team_grok_homes_json" ]; then
  escaped_team_grok_homes="$(printf %s "$configured_team_grok_homes_json" | sed -e "s/&/\\&amp;/g" -e "s/</\\&lt;/g" -e "s/>/\\&gt;/g")"
  printf "    <key>MODEL_PROXY_TEAM_GROK_HOMES_JSON</key>\n    <string>%s</string>\n" "$escaped_team_grok_homes" >> "$plist"
fi
if [ -n "$configured_team_usage_path" ]; then
  printf '    <key>MODEL_PROXY_TEAM_USAGE_PATH</key>\n' >> "$plist"
  printf '    <string>%s</string>\n' "$configured_team_usage_path" >> "$plist"
fi
if [ -n "$configured_retry_after_quota_rotation" ]; then
  printf '    <key>MODEL_PROXY_CODEX_RETRY_AFTER_QUOTA_ROTATION</key>\n' >> "$plist"
  printf '    <string>%s</string>\n' "$configured_retry_after_quota_rotation" >> "$plist"
fi
if [ -n "$configured_disable_fast_priority_service_tier" ]; then
  printf '    <key>MODEL_PROXY_CODEX_DISABLE_FAST_PRIORITY_SERVICE_TIER</key>\n' >> "$plist"
  printf '    <string>%s</string>\n' "$configured_disable_fast_priority_service_tier" >> "$plist"
fi
if [ -n "$configured_responses_stateful_rewrite" ]; then
  printf '    <key>MODEL_PROXY_RESPONSES_STATEFUL_REWRITE</key>\n' >> "$plist"
  printf '    <string>%s</string>\n' "$configured_responses_stateful_rewrite" >> "$plist"
fi
if [ -n "$configured_responses_compact_threshold_tokens" ]; then
  printf '    <key>MODEL_PROXY_CODEX_RESPONSES_COMPACT_THRESHOLD_TOKENS</key>\n' >> "$plist"
  printf '    <string>%s</string>\n' "$configured_responses_compact_threshold_tokens" >> "$plist"
fi
if [ -n "$configured_force_reasoning_effort" ]; then
  printf '    <key>MODEL_PROXY_CODEX_FORCE_REASONING_EFFORT</key>\n' >> "$plist"
  printf '    <string>%s</string>\n' "$configured_force_reasoning_effort" >> "$plist"
fi
cat >> "$plist" <<PLIST
    <key>MODEL_PROXY_HOST</key>
    <string>${process.env.MODEL_PROXY_BIND_LOOPBACK === '1' ? '127.0.0.1' : '0.0.0.0'}</string>
    <key>MODEL_PROXY_PORT</key>
    <string>$HTTP_PORT</string>
    <key>MODEL_PROXY_HTTP2_PORT</key>
    <string>$HTTP2_PORT</string>
    <key>MODEL_PROXY_REQUEST_LOG_PATH</key>
    <string>$SERVICE_DIR/logs/requests.jsonl</string>
    <key>MODEL_PROXY_REQUEST_LOG_MAX_BYTES</key>
    <string>52428800</string>
    <key>MODEL_PROXY_REQUEST_LOG_MAX_FILES</key>
    <string>5</string>
    <key>MODEL_PROXY_RESPONSES_TRANSPORT_CACHE_DIR</key>
    <string>$SERVICE_DIR/runtime/responses-transport-cache</string>
PLIST
if [ -n "$configured_trusted_worker_public_key" ]; then
  printf '    <key>MODEL_PROXY_TRUSTED_WORKER_PUBLIC_KEY</key>\n' >> "$plist"
  printf '    <string>%s</string>\n' "$configured_trusted_worker_public_key" >> "$plist"
fi
if [ -n "$configured_glm_fallback_base_url" ]; then
  printf '    <key>MODEL_PROXY_GLM_FALLBACK_BASE_URL</key>\n' >> "$plist"
  printf '    <string>%s</string>\n' "$configured_glm_fallback_base_url" >> "$plist"
fi
if [ -n "$configured_glm_fallback_api_key_file" ]; then
  printf '    <key>MODEL_PROXY_GLM_FALLBACK_API_KEY_FILE</key>\n' >> "$plist"
  printf '    <string>%s</string>\n' "$configured_glm_fallback_api_key_file" >> "$plist"
fi
if [ -n "$configured_glm_fallback_spend_path" ]; then
  printf '    <key>MODEL_PROXY_GLM_FALLBACK_SPEND_PATH</key>\n' >> "$plist"
  printf '    <string>%s</string>\n' "$configured_glm_fallback_spend_path" >> "$plist"
fi
if [ -n "$configured_glm_fallback_spend_limit_usd" ]; then
  printf '    <key>MODEL_PROXY_GLM_FALLBACK_SPEND_LIMIT_USD</key>\n' >> "$plist"
  printf '    <string>%s</string>\n' "$configured_glm_fallback_spend_limit_usd" >> "$plist"
fi
cat >> "$plist" <<PLIST
    <key>PATH</key>
    <string>$node_dir/bin:$release_dir/node_modules/.bin:$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>StandardOutPath</key>
  <string>$SERVICE_DIR/logs/service.log</string>
  <key>StandardErrorPath</key>
  <string>$SERVICE_DIR/logs/service.err.log</string>
</dict>
</plist>
PLIST
mkdir -p "$SERVICE_DIR/logs"
chmod u+rwx "$SERVICE_DIR/logs" || true
plutil -lint "$plist"
if [ "$GLM_PORT" != "0" ]; then
  "$node_bin" "$release_dir/scripts/provision-glm-sidecar.mjs" \
    "$SERVICE_DIR" "$LAUNCHD_LABEL.glm" "$GLM_PORT" "$GLM_ACCOUNT" "$plist"
  plutil -lint "$plist"
fi

wait_for_model_proxy_health() {
  max_attempts="$1"
  for attempt in $(seq 1 "$max_attempts"); do
    health_json="$(curl -fsS http://127.0.0.1:$HTTP_PORT/health 2>/dev/null || true)"
    if [ -n "$health_json" ]; then
      echo "$health_json"
      if [ -n "$configured_codex_homes" ]; then
        expected_pool_size="$(CONFIGURED_CODEX_HOMES="$configured_codex_homes" "$node_bin" -e 'const homes=(process.env.CONFIGURED_CODEX_HOMES||"").split(require("node:path").delimiter).map(s=>s.trim()).filter(Boolean); console.log(new Set(homes).size)')"
        actual_pool_size="$(HEALTH_JSON="$health_json" "$node_bin" -e 'const health=JSON.parse(process.env.HEALTH_JSON||"{}"); console.log(health.codexHomePoolSize ?? "")')"
        if [ "$actual_pool_size" != "$expected_pool_size" ]; then
          echo "model proxy loaded Codex home pool size $actual_pool_size, expected $expected_pool_size" >&2
          return 2
        fi
      fi
      selection_strategy="$(HEALTH_JSON="$health_json" "$node_bin" -e 'const health=JSON.parse(process.env.HEALTH_JSON||"{}"); console.log(health.codexHomeSelectionStrategy ?? "")')"
      if [ "$selection_strategy" != "session_affinity" ]; then
        echo "model proxy selection strategy is $selection_strategy, expected session_affinity" >&2
        return 2
      fi
      actual_compact_threshold="$(HEALTH_JSON="$health_json" "$node_bin" -e 'const health=JSON.parse(process.env.HEALTH_JSON||"{}"); console.log(health.codexResponsesCompactThresholdTokens ?? "")')"
      if [ "$actual_compact_threshold" != "$configured_responses_compact_threshold_tokens" ]; then
        echo "model proxy compact threshold is $actual_compact_threshold, expected $configured_responses_compact_threshold_tokens" >&2
        return 2
      fi
      return 0
    fi
    sleep 1
  done
  return 1
}

reload_model_proxy_launchd() {
  launchd_service="gui/$(id -u)/$LAUNCHD_LABEL"
  launchctl bootout "$launchd_service" 2>/dev/null || launchctl unload "$plist" 2>/dev/null || true
  wait_attempt=0
  while launchctl print "$launchd_service" >/dev/null 2>&1 && [ "$wait_attempt" -lt 20 ]; do
    sleep 0.25
    wait_attempt=$((wait_attempt + 1))
  done
  bootstrap_attempt=0
  while ! launchctl bootstrap "gui/$(id -u)" "$plist" 2>/dev/null && [ "$bootstrap_attempt" -lt 4 ]; do
    bootstrap_attempt=$((bootstrap_attempt + 1))
    sleep 1
  done
  if ! launchctl print "$launchd_service" >/dev/null 2>&1; then
    echo "[model-proxy deploy] launchctl bootstrap failed; trying launchctl load fallback" >&2
    launchctl load "$plist" || true
  fi
  launchctl kickstart "gui/$(id -u)/$LAUNCHD_LABEL" 2>/dev/null || true
}

rollback_model_proxy_release() {
  echo "[model-proxy deploy] new release failed health check; rolling back" >&2
  if [ -n "$previous_current" ] && [ -d "$previous_current" ]; then
    ln -sfn "$previous_current" "$SERVICE_DIR/current"
  fi
  if [ -n "$plist_backup" ] && [ -f "$plist_backup" ]; then
    cp "$plist_backup" "$plist"
  fi
  reload_model_proxy_launchd
  if wait_for_model_proxy_health 45; then
    echo "[model-proxy deploy] rollback healthy" >&2
  else
    echo "[model-proxy deploy] rollback did not become healthy" >&2
  fi
}

reload_model_proxy_launchd
echo "node=$("$node_bin" --version)"
echo "codex=$("$codex_bin" --version)"
wait_for_model_proxy_health 60 && exit 0
echo "model proxy did not become healthy within 60s" >&2
launchctl print "gui/$(id -u)/$LAUNCHD_LABEL" >&2 || true
tail -80 "$SERVICE_DIR/logs/service.err.log" >&2 || true
tail -80 "$SERVICE_DIR/logs/service.log" >&2 || true
rollback_model_proxy_release
exit 1
`;

  const remoteCommand = [
    'bash',
    '-s',
    '--',
    shellQuote(serviceDir),
    shellQuote(releaseId),
    shellQuote(basename(bundlePath)),
    shellQuote(nodeVersion),
    shellQuote(launchdLabel),
    String(httpPort),
    String(http2Port),
    String(glmTokenFile ? glmPort : 0),
    shellQuote(glmAccount),
  ].join(' ');
  const output = ssh(remoteCommand, { input: remoteScript, capture: true }).trim();
  console.log(output);

  if (expectedFingerprint && !output.includes(expectedFingerprint)) {
    console.error(
      '[model-proxy deploy] health fingerprint did not match expected trusted worker key'
    );
    process.exit(1);
  }
  console.log('[model-proxy deploy] complete');
} finally {
  rmSync(tempRoot, { recursive: true, force: true });
}
