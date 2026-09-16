#!/usr/bin/env node
// Opt-in local Codex exec launcher. No deployment or default-provider changes.
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
if (args[0] === '--') args.shift();
const serveOnly = args[0] === '--serve';
if (serveOnly) args.shift();
if (args.includes('--help')) {
  console.log(`Run GLM 5.3 Flash through Cloudflare with the Codex exec harness.
Usage: node scripts/tools/codex-cloudflare-glm.mjs -- [codex exec options] [prompt]
Private gateway service: --serve (requires an explicit inference credential and MODEL_PROXY_GLM_FALLBACK_API_KEY or its _FILE; loopback port 4011, override AGLIT_GLM_PORT).
Image example: ... -- --image /path/to/image.png -- "Describe the image"

Setup: python3 -m venv node_modules/.cache/aglit-glm-codex/venv
       node_modules/.cache/aglit-glm-codex/venv/bin/pip install 'litellm[proxy]==1.101.0' 'prisma==0.15.0'
Auth: CLOUDFLARE_GLM_TOKEN or CLOUDFLARE_GLM_TOKEN_FILE (owner-only).
CLI-only fallback: existing Wrangler OAuth (run wrangler whoami to refresh).
The long-running --serve mode never falls back to personal Wrangler OAuth.
Overrides: CLOUDFLARE_ACCOUNT_ID, AGLIT_GLM_WRANGLER_CONFIG,
           AGLIT_GLM_CODEX_BIN (real Codex binary), AGLIT_GLM_PYTHON.
No default settings are changed. The local authenticated adapter exits with Codex.
Reasoning effort is omitted upstream due to the LiteLLM 1.101.0 mapping mismatch.
Only the local Codex exec path is validated; this does not register a product provider.`);
  process.exit(0);
}

const python =
  process.env.AGLIT_GLM_PYTHON ||
  join(
    root,
    'node_modules/.cache/aglit-glm-codex/venv',
    process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'
  );
const codex =
  process.env.AGLIT_GLM_CODEX_BIN ||
  ['/opt/homebrew/bin/codex', '/usr/local/bin/codex'].find(existsSync);
const account = process.env.CLOUDFLARE_ACCOUNT_ID || '8ccd8a0c0c37fbe50594937c55680004';
if (!/^[a-f0-9]{32}$/i.test(account))
  throw new Error('CLOUDFLARE_ACCOUNT_ID must be a 32-character account ID.');
if (!existsSync(python) || (!serveOnly && !codex))
  throw new Error(
    'Missing LiteLLM environment or real Codex binary; run this launcher with --help for setup.'
  );

const privateCredential = (value, file) => {
  if (file) {
    const stat = statSync(file);
    if (!stat.isFile() || (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)) {
      throw new Error('GLM credential files must be owner-only regular files.');
    }
    const credential = readFileSync(file, 'utf8').trim();
    if (!credential) throw new Error('GLM credential file is empty.');
    return credential;
  }
  return value?.trim();
};
let token = privateCredential(
  process.env.CLOUDFLARE_GLM_TOKEN,
  process.env.CLOUDFLARE_GLM_TOKEN_FILE
);
if (!token && !serveOnly) {
  const paths = process.env.AGLIT_GLM_WRANGLER_CONFIG
    ? [process.env.AGLIT_GLM_WRANGLER_CONFIG]
    : [
        join(
          process.env.XDG_CONFIG_HOME || join(homedir(), '.config'),
          '.wrangler/config/default.toml'
        ),
        join(homedir(), 'Library/Preferences/.wrangler/config/default.toml'),
      ];
  for (const path of paths) {
    if (!existsSync(path)) continue;
    const config = readFileSync(path, 'utf8');
    const value = config.match(/^oauth_token\s*=\s*("[^"\n]+")/m);
    const expires = config.match(/^expiration_time\s*=\s*"([^"\n]+)"/m)?.[1];
    if (expires && Date.parse(expires) <= Date.now()) continue;
    if (value) {
      token = JSON.parse(value[1]);
      break;
    }
  }
}
if (!token)
  throw new Error(
    serveOnly
      ? 'Private GLM service requires CLOUDFLARE_GLM_TOKEN or CLOUDFLARE_GLM_TOKEN_FILE.'
      : 'No current Workers AI credential. Refresh existing Wrangler login with wrangler whoami, or set CLOUDFLARE_GLM_TOKEN.'
  );

const key = serveOnly
  ? privateCredential(
      process.env.MODEL_PROXY_GLM_FALLBACK_API_KEY,
      process.env.MODEL_PROXY_GLM_FALLBACK_API_KEY_FILE
    )
  : `sk-${randomBytes(32).toString('hex')}`;
if (!key) throw new Error('Private service requires MODEL_PROXY_GLM_FALLBACK_API_KEY.');
const affinity = randomUUID();
const directory = mkdtempSync(join(tmpdir(), 'aglit-glm-codex-'));
let proxy;
let child;
let interrupted = false;
const stop = async proc => {
  if (!proc?.pid || proc.exitCode !== null || proc.signalCode !== null) return;
  const exited = new Promise(resolve => proc.once('exit', resolve));
  proc.kill('SIGTERM');
  const timer = setTimeout(() => proc.kill('SIGKILL'), 5000);
  await exited;
  clearTimeout(timer);
};
const interrupt = () => {
  interrupted = true;
  child?.kill('SIGINT');
  proxy?.kill('SIGTERM');
};
process.on('SIGINT', interrupt);
process.on('SIGTERM', interrupt);
try {
  const reservation = createServer();
  await new Promise((resolve, reject) => {
    reservation.once('error', reject);
    reservation.listen(
      serveOnly ? Number(process.env.AGLIT_GLM_PORT || 4011) : 0,
      '127.0.0.1',
      resolve
    );
  });
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const configuration = {
    model_list: [
      {
        model_name: 'glm-5.3-flash-cloudflare',
        litellm_params: {
          model: 'openai/@cf/zai-org/glm-5.3-flash',
          api_base: `https://api.cloudflare.com/client/v4/accounts/${account}/ai/v1`,
          api_key: 'os.environ/CLOUDFLARE_GLM_TOKEN',
          use_chat_completions_api: true,
          additional_drop_params: ['reasoning_effort'],
          extra_headers: { 'x-session-affinity': affinity },
        },
        model_info: { mode: 'chat', supports_vision: true, supports_function_calling: true },
      },
    ],
    litellm_settings: { drop_params: true, telemetry: false },
    general_settings: {
      master_key: 'os.environ/AGLIT_GLM_PROXY_KEY',
      custom_auth: 'codex_cloudflare_glm_auth.authenticate',
    },
  };
  const configPath = join(directory, 'proxy.yaml');
  writeFileSync(configPath, JSON.stringify(configuration), { mode: 0o600 });
  writeFileSync(
    join(directory, 'codex_cloudflare_glm_auth.py'),
    readFileSync(join(root, 'scripts/tools/codex_cloudflare_glm_auth.py')),
    { mode: 0o600 }
  );
  // Cloudflare auth belongs only to the adapter, never to the model's shell tools.
  const proxyEnv = {
    ...process.env,
    CLOUDFLARE_GLM_TOKEN: token,
    AGLIT_GLM_PROXY_KEY: key,
    LITELLM_LOCAL_MODEL_COST_MAP: 'True',
  };
  proxy = spawn(
    python,
    [
      '-c',
      'from litellm import run_server; run_server()',
      '--config',
      configPath,
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
    ],
    { env: proxyEnv, stdio: 'ignore' }
  );
  let launchError;
  proxy.on('error', error => {
    launchError = error;
  });
  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let attempt = 0; attempt < 120 && !interrupted; attempt++) {
    if (launchError || proxy.exitCode !== null || proxy.signalCode !== null)
      throw new Error('LiteLLM failed to start. Verify the pinned dependency environment.');
    try {
      const result = await fetch(`${base}/v1/models`, {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(1000),
      });
      if (result.ok) {
        ready = true;
        break;
      }
    } catch {
      /* Wait for the owned adapter to bind. */
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  if (!ready) throw new Error('Local adapter did not become ready.');
  const unauthorized = await fetch(`${base}/v1/models`, { signal: AbortSignal.timeout(2000) });
  if (![401, 403].includes(unauthorized.status))
    throw new Error('Local adapter failed its unauthenticated access check.');
  const deniedInference = await fetch(`${base}/v1/responses`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer invalid-key' },
    body: JSON.stringify({
      model: 'glm-5.3-flash-cloudflare',
      input: 'Unauthorized request must not execute.',
    }),
    signal: AbortSignal.timeout(2000),
  });
  if (![401, 403].includes(deniedInference.status))
    throw new Error('Local adapter failed its invalid-credential inference check.');
  if (serveOnly) {
    console.log(`GLM compatibility service ready at ${base}/v1 (loopback, authenticated).`);
    await new Promise(resolve => {
      if (proxy.exitCode !== null || proxy.signalCode !== null) return resolve();
      proxy.once('exit', resolve);
    });
    if (!interrupted) process.exitCode = 1;
  } else {
    const codexEnv = { ...process.env, AGLIT_GLM_PROXY_KEY: key };
    delete codexEnv.CLOUDFLARE_GLM_TOKEN;
    delete codexEnv.CLOUDFLARE_API_TOKEN;
    delete codexEnv.CLOUDFLARE_GLM_TOKEN_FILE;
    delete codexEnv.MODEL_PROXY_GLM_FALLBACK_API_KEY;
    delete codexEnv.MODEL_PROXY_GLM_FALLBACK_API_KEY_FILE;
    delete codexEnv.AGLIT_GLM_WRANGLER_CONFIG;
    const overrides = {
      model_provider: 'cloudflare_glm',
      model: 'glm-5.3-flash-cloudflare',
      'model_providers.cloudflare_glm.name': 'Cloudflare GLM via LiteLLM',
      'model_providers.cloudflare_glm.base_url': `${base}/v1`,
      'model_providers.cloudflare_glm.env_key': 'AGLIT_GLM_PROXY_KEY',
      'model_providers.cloudflare_glm.wire_api': 'responses',
      'model_providers.cloudflare_glm.request_max_retries': 0,
      'model_providers.cloudflare_glm.stream_max_retries': 0,
      'features.enable_request_compression': false,
      'shell_environment_policy.inherit': 'core',
      web_search: 'disabled',
    };
    const configArgs = Object.entries(overrides).flatMap(([key, value]) => [
      '-c',
      `${key}=${JSON.stringify(value)}`,
    ]);
    child = spawn(codex, ['exec', '--ignore-user-config', ...configArgs, ...args], {
      env: codexEnv,
      stdio: 'inherit',
    });
    process.exitCode = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', code => resolve(code ?? 1));
    });
  }
} finally {
  await stop(child);
  await stop(proxy);
  rmSync(directory, { recursive: true, force: true });
  process.off('SIGINT', interrupt);
  process.off('SIGTERM', interrupt);
}
