import {
  createHash,
  createPublicKey,
  timingSafeEqual,
  verify as verifySignature,
} from 'node:crypto';
import { spawn } from 'node:child_process';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import http, { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
import { delimiter as pathDelimiter } from 'node:path';
import { fileURLToPath, URL } from 'node:url';

type ServiceConfig = {
  host: string;
  port: number;
  upstreamBaseUrl: string | null;
  upstreamAuthorization: string | null;
  backend?: 'proxy' | 'codex';
  codexCliPath?: string;
  codexHome?: string;
  codexHomes?: string[];
  codexExtraPath?: string | null;
  codexBackendBaseUrl?: string;
  codexRefreshTokenUrl?: string;
  codexRefreshTimeoutMs?: number;
  allowUnsignedRequests?: boolean;
  trustedWorkerPublicKey?: string;
};

type RuntimeState = {
  activeCodexHomeIndex: number;
};

const DEFAULT_PORT = 49280;
const DEFAULT_HOST = '127.0.0.1';
const DISPATCH_SIGNATURE_TOLERANCE_SECONDS = 300;
const CODEX_OAUTH_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
const CODEX_REFRESH_TOKEN_URL = 'https://auth.openai.com/oauth/token';
const CODEX_REFRESH_TIMEOUT_MS = 30_000;
const TRUSTED_WORKER_PUBLIC_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAoeWRN/V9J6sBqpQY2taCQ1kVfr1+bSYy16tApg04EPTzmjMXYHbsbjFj4/yIsE40CxN+ZmbpaPESkTOXz+Q72acmJ8pO6VJMr2kzIumzjuyn+vb3GsLbCdgnFyWg9Wfnqjs0KLc43nGfem/h9M0HfWDRqL1F/QswCdfFq5POKOzagTR9BdFH1DmlFLbzF5elbhtPmKwz9yWJRMUKFO7LCY/5PRVHpburW/wLE/rqhFsLT/6BX1CWApGCOOcH/fHD2TTrdkkK7Hdfrh2cd7w57vHPA4UD4KD80k+YWbMVUsSPwXfYk2SYL3Kddd6FfxCx04TRZYfaTcKzkTUYDmgYJwIDAQAB';
const codexTokenRefreshPromises = new Map<string, Promise<boolean>>();

const normalizePublicKeyMaterial = (input: string): string =>
  input.includes('BEGIN PUBLIC KEY')
    ? input
        .replace(/-----BEGIN PUBLIC KEY-----/g, '')
        .replace(/-----END PUBLIC KEY-----/g, '')
        .replace(/\s/g, '')
    : input.replace(/\s/g, '');

const trustedWorkerPublicKey = (config: ServiceConfig): string =>
  normalizePublicKeyMaterial(config.trustedWorkerPublicKey || TRUSTED_WORKER_PUBLIC_KEY).trim();

const trustedWorkerPublicKeyFingerprint = (config: ServiceConfig): string =>
  createHash('sha256').update(Buffer.from(trustedWorkerPublicKey(config), 'base64')).digest('hex');

const readBody = async (req: IncomingMessage): Promise<Buffer> => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
};

const bodySha256Hex = (body: Buffer): string => {
  return createHash('sha256').update(body).digest('hex');
};

const normalizeBase64DerOrPem = (input: string, pemLabel: string): Buffer => {
  const trimmed = input.trim();
  const normalized = trimmed.includes(`BEGIN ${pemLabel}`)
    ? trimmed
        .replace(new RegExp(`-----BEGIN ${pemLabel}-----`, 'g'), '')
        .replace(new RegExp(`-----END ${pemLabel}-----`, 'g'), '')
        .replace(/\s/g, '')
    : trimmed.replace(/\s/g, '');
  return Buffer.from(normalized, 'base64');
};

const verifyRsaSha256 = (
  publicKeyMaterial: string,
  canonical: string,
  signature: string
): boolean => {
  try {
    const publicKey = createPublicKey({
      key: normalizeBase64DerOrPem(publicKeyMaterial, 'PUBLIC KEY'),
      format: 'der',
      type: 'spki',
    });
    return verifySignature(
      'sha256',
      Buffer.from(canonical, 'utf8'),
      publicKey,
      Buffer.from(signature, 'base64')
    );
  } catch {
    return false;
  }
};

const buildCanonicalDispatch = (params: {
  method: string;
  path: string;
  timestamp: string;
  nonce: string;
  workerId: string;
  bodySha256: string;
}): string =>
  [
    `method=${params.method.toUpperCase()}`,
    `path=${params.path}`,
    `timestamp=${params.timestamp}`,
    `nonce=${params.nonce}`,
    `workerId=${params.workerId}`,
    `bodySha256=${params.bodySha256}`,
  ].join('\n');

const safeEqual = (left: string, right: string): boolean => {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
};

const json = (res: ServerResponse, status: number, body: Record<string, unknown>) => {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
};

const sse = (res: ServerResponse, event: Record<string, unknown>) => {
  res.write(`data: ${JSON.stringify(event)}\n\n`);
};

const extractPromptText = (payload: unknown): string => {
  if (!payload || typeof payload !== 'object') {
    return '';
  }
  const input = (payload as Record<string, unknown>).input;
  if (typeof input === 'string') {
    return input;
  }
  if (!Array.isArray(input)) {
    return '';
  }
  const chunks: string[] = [];
  for (const item of input) {
    if (!item || typeof item !== 'object') continue;
    const content = (item as Record<string, unknown>).content;
    if (typeof content === 'string') {
      chunks.push(content);
    } else if (Array.isArray(content)) {
      for (const part of content) {
        if (
          part &&
          typeof part === 'object' &&
          typeof (part as Record<string, unknown>).text === 'string'
        ) {
          chunks.push((part as Record<string, string>).text);
        }
      }
    }
  }
  return chunks.join('\n').trim();
};

const parseJsonLine = (line: string): Record<string, unknown> | null => {
  try {
    const parsed = JSON.parse(line);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

const singleHeader = (headers: IncomingHttpHeaders, name: string): string | null => {
  const value = headers[name.toLowerCase()];
  if (Array.isArray(value)) {
    return value[0] ?? null;
  }
  return typeof value === 'string' && value.trim() ? value.trim() : null;
};

const codexCliModelArgument = (model: string | null): string[] => {
  if (!model || model === 'codex') {
    return [];
  }
  return ['--model', model];
};

const resolveConfiguredCodexHomes = (config: ServiceConfig): string[] => {
  const configured = (config.codexHomes || [])
    .map(home => home.trim())
    .filter(Boolean);
  if (configured.length > 0) {
    return Array.from(new Set(configured));
  }
  const fallback = (config.codexHome || `${process.env.HOME}/.codex`).trim();
  return fallback ? [fallback] : [];
};

const normalizeActiveCodexHomeIndex = (state: RuntimeState, homeCount: number): number => {
  if (homeCount <= 0) {
    state.activeCodexHomeIndex = 0;
    return 0;
  }
  const normalized = ((state.activeCodexHomeIndex % homeCount) + homeCount) % homeCount;
  state.activeCodexHomeIndex = normalized;
  return normalized;
};

const rotateActiveCodexHome = (
  config: ServiceConfig,
  state: RuntimeState,
  reason: string,
  details: Record<string, unknown> = {}
): string | null => {
  const homes = resolveConfiguredCodexHomes(config);
  if (homes.length <= 1) {
    return null;
  }
  const previousIndex = normalizeActiveCodexHomeIndex(state, homes.length);
  const nextIndex = (previousIndex + 1) % homes.length;
  state.activeCodexHomeIndex = nextIndex;
  const nextHome = homes[nextIndex] ?? null;
  console.warn('[ModelProxy] Rotated active Codex home', {
    reason,
    previousIndex,
    nextIndex,
    previousHome: homes[previousIndex],
    nextHome,
    ...details,
  });
  return nextHome;
};

const codexEventErrorMessage = (event: Record<string, unknown>): string | null => {
  let rawMessage: string | null = null;
  if (typeof event.message === 'string') {
    rawMessage = event.message;
  } else if (event.error && typeof event.error === 'object') {
    const errorMessage = (event.error as Record<string, unknown>).message;
    rawMessage = typeof errorMessage === 'string' ? errorMessage : null;
  }
  if (!rawMessage) {
    return null;
  }
  try {
    const parsed = JSON.parse(rawMessage);
    const nestedError =
      parsed && typeof parsed === 'object'
        ? (parsed as Record<string, unknown>).error
        : null;
    const nestedMessage =
      nestedError && typeof nestedError === 'object'
        ? (nestedError as Record<string, unknown>).message
        : null;
    return typeof nestedMessage === 'string' && nestedMessage.trim()
      ? nestedMessage
      : rawMessage;
  } catch {
    return rawMessage;
  }
};

const verifyDispatch = (
  req: IncomingMessage,
  body: Buffer,
  config: ServiceConfig
): { ok: true } | { ok: false; status: number; message: string } => {
  const timestamp = singleHeader(req.headers, 'x-aglit-request-timestamp');
  const nonce = singleHeader(req.headers, 'x-aglit-request-nonce');
  const workerId = singleHeader(req.headers, 'x-aglit-worker-id');
  const suppliedBodySha = singleHeader(req.headers, 'x-aglit-body-sha256');
  const signedPath = singleHeader(req.headers, 'x-aglit-signed-path');
  const signature = singleHeader(req.headers, 'x-aglit-request-signature');
  const algorithm = singleHeader(req.headers, 'x-aglit-signature-algorithm');
  const version = singleHeader(req.headers, 'x-aglit-signature-version');
  if (!timestamp || !nonce || !workerId || !suppliedBodySha || !signature) {
    return { ok: false, status: 401, message: 'Missing signed dispatch headers.' };
  }

  const timestampMs = Date.parse(timestamp);
  if (!Number.isFinite(timestampMs)) {
    return { ok: false, status: 401, message: 'Invalid dispatch timestamp.' };
  }
  const skewSeconds = Math.abs(Date.now() - timestampMs) / 1000;
  if (skewSeconds > DISPATCH_SIGNATURE_TOLERANCE_SECONDS) {
    return { ok: false, status: 401, message: 'Dispatch timestamp is outside tolerance.' };
  }

  const actualBodySha = bodySha256Hex(body);
  if (!safeEqual(suppliedBodySha, actualBodySha)) {
    return { ok: false, status: 401, message: 'Dispatch body hash mismatch.' };
  }

  const requestUrl = req.url || '/';
  if (signedPath && signedPath !== requestUrl) {
    return { ok: false, status: 401, message: 'Dispatch signed path mismatch.' };
  }
  const canonical = buildCanonicalDispatch({
    method: req.method || 'GET',
    path: signedPath ?? requestUrl,
    timestamp,
    nonce,
    workerId,
    bodySha256: actualBodySha,
  });

  if (version !== 'v1' || algorithm !== 'RSA-SHA256') {
    return { ok: false, status: 401, message: 'Unsupported dispatch signature algorithm.' };
  }
  if (!verifyRsaSha256(trustedWorkerPublicKey(config), canonical, signature)) {
    return { ok: false, status: 401, message: 'Invalid dispatch signature.' };
  }

  return { ok: true };
};

const stripHopByHopHeaders = (headers: IncomingHttpHeaders): Headers => {
  const forwarded = new Headers();
  const blocked = new Set([
    'connection',
    'content-length',
    'host',
    'keep-alive',
    'proxy-authenticate',
    'proxy-authorization',
    'te',
    'trailer',
    'transfer-encoding',
    'upgrade',
    'x-aglit-authenticated-user-id',
    'x-aglit-authenticated-user-email',
    'x-aglit-body-sha256',
    'x-aglit-company-id',
    'x-aglit-company-tier',
    'x-aglit-dispatch-id',
    'x-aglit-request-nonce',
    'x-aglit-request-signature',
    'x-aglit-request-timestamp',
    'x-aglit-signed-path',
    'x-aglit-signature-algorithm',
    'x-aglit-signature-version',
    'x-aglit-worker-id',
    'x-forwarded-for',
    'x-forwarded-host',
    'x-forwarded-proto',
    'x-real-ip',
    'forwarded',
    'cdn-loop',
  ]);

  for (const [key, value] of Object.entries(headers)) {
    const lowerKey = key.toLowerCase();
    if (blocked.has(lowerKey) || lowerKey.startsWith('cf-') || value === undefined) {
      continue;
    }
    if (Array.isArray(value)) {
      forwarded.set(key, value.join(', '));
    } else {
      forwarded.set(key, value);
    }
  }
  return forwarded;
};

const copyHeaders = (source: Headers, res: ServerResponse) => {
  source.forEach((value, key) => {
    if (key.toLowerCase() === 'content-encoding') {
      return;
    }
    res.setHeader(key, value);
  });
};

type CodexAuthJson = {
  tokens?: {
    access_token?: unknown;
    refresh_token?: unknown;
  };
  last_refresh?: unknown;
  [key: string]: unknown;
};

const resolveCodexAuthPath = (config: ServiceConfig, codexHome?: string): string =>
  `${codexHome || config.codexHome || `${process.env.HOME}/.codex`}/auth.json`;

const readCodexAuthJson = (config: ServiceConfig, codexHome?: string): CodexAuthJson | null => {
  const authPath = resolveCodexAuthPath(config, codexHome);
  try {
    const parsed = JSON.parse(readFileSync(authPath, 'utf8')) as CodexAuthJson;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
};

const resolveCodexAccessToken = (config: ServiceConfig, codexHome?: string): string | null => {
  const accessToken = readCodexAuthJson(config, codexHome)?.tokens?.access_token;
  return typeof accessToken === 'string' && accessToken.trim() ? accessToken.trim() : null;
};

const decodeJwtPayload = (token: string): Record<string, unknown> | null => {
  const [, payload] = token.split('.');
  if (!payload) {
    return null;
  }
  try {
    const decoded = Buffer.from(payload, 'base64url').toString('utf8');
    const parsed = JSON.parse(decoded);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

const codexAccessTokenExpiresSoon = (accessToken: string | null): boolean => {
  if (!accessToken) {
    return true;
  }
  const exp = decodeJwtPayload(accessToken)?.exp;
  if (typeof exp !== 'number' || !Number.isFinite(exp)) {
    return false;
  }
  return exp * 1000 <= Date.now() + 60_000;
};

const runCodexRefreshProbe = (config: ServiceConfig, codexHome?: string): Promise<boolean> =>
  new Promise(resolve => {
    const codexCliPath = config.codexCliPath || 'codex';
    const resolvedCodexHome = codexHome || config.codexHome || `${process.env.HOME}/.codex`;
    const env = {
      ...process.env,
      ...(config.codexExtraPath
        ? { PATH: `${config.codexExtraPath}:${process.env.PATH ?? ''}` }
        : {}),
      CODEX_HOME: resolvedCodexHome,
    };
    const child = spawn(
      codexCliPath,
      [
        'exec',
        '--skip-git-repo-check',
        '--json',
        '-c',
        'tools.view_image=false',
        '-c',
        'model_reasoning_effort=low',
        'Reply with OK.',
      ],
      {
        cwd: process.cwd(),
        env,
        stdio: ['ignore', 'ignore', 'pipe'],
      }
    );
    let stderr = '';
    const timeout = setTimeout(() => {
      child.kill('SIGTERM');
      console.warn('[ModelProxy] Codex auth refresh probe timed out.');
      resolve(false);
    }, config.codexRefreshTimeoutMs ?? CODEX_REFRESH_TIMEOUT_MS);
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => {
      stderr += chunk;
    });
    child.on('error', error => {
      clearTimeout(timeout);
      console.warn('[ModelProxy] Codex auth refresh probe failed to start', {
        message: error.message,
      });
      resolve(false);
    });
    child.on('close', code => {
      clearTimeout(timeout);
      if (code !== 0) {
        console.warn('[ModelProxy] Codex auth refresh probe failed', {
          code,
          stderr: stderr.trim().slice(0, 500),
        });
      }
      resolve(code === 0);
    });
  });

const refreshCodexAuthTokenDirect = async (
  config: ServiceConfig,
  codexHome?: string
): Promise<boolean> => {
  const authJson = readCodexAuthJson(config, codexHome);
  const refreshToken =
    typeof authJson?.tokens?.refresh_token === 'string' ? authJson.tokens.refresh_token.trim() : '';
  if (!authJson || !refreshToken) {
    return false;
  }

  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    config.codexRefreshTimeoutMs ?? CODEX_REFRESH_TIMEOUT_MS
  );
  let response: globalThis.Response;
  try {
    response = await fetch(config.codexRefreshTokenUrl || CODEX_REFRESH_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: CODEX_OAUTH_CLIENT_ID,
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      }),
      signal: controller.signal,
    });
  } catch (error) {
    console.warn('[ModelProxy] Direct Codex auth token refresh failed', {
      message: error instanceof Error ? error.message : String(error),
    });
    return false;
  } finally {
    clearTimeout(timeout);
  }

  const text = await response.text().catch(() => '');
  if (!response.ok) {
    const errorSummary = summarizeErrorBody(text);
    console.warn('[ModelProxy] Direct Codex auth token refresh was rejected', {
      status: response.status,
      ...errorSummary,
    });
    return false;
  }

  let payload: { access_token?: unknown; refresh_token?: unknown } = {};
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    console.warn('[ModelProxy] Direct Codex auth token refresh returned invalid JSON.');
    return false;
  }
  const accessToken =
    typeof payload.access_token === 'string' && payload.access_token.trim()
      ? payload.access_token.trim()
      : null;
  if (!accessToken) {
    console.warn('[ModelProxy] Direct Codex auth token refresh response was missing access_token.');
    return false;
  }

  const nextAuthJson: CodexAuthJson = {
    ...authJson,
    tokens: {
      ...(authJson.tokens || {}),
      access_token: accessToken,
      refresh_token:
        typeof payload.refresh_token === 'string' && payload.refresh_token.trim()
          ? payload.refresh_token.trim()
          : refreshToken,
    },
    last_refresh: new Date().toISOString(),
  };
  try {
    writeFileSync(resolveCodexAuthPath(config, codexHome), JSON.stringify(nextAuthJson, null, 2), 'utf8');
    return true;
  } catch (error) {
    console.warn('[ModelProxy] Failed to persist refreshed Codex auth token', {
      message: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
};

const refreshCodexAuthToken = async (
  config: ServiceConfig,
  codexHome?: string
): Promise<boolean> => {
  const refreshKey = codexHome || config.codexHome || `${process.env.HOME}/.codex`;
  const existing = codexTokenRefreshPromises.get(refreshKey);
  if (existing) {
    return existing;
  }
  const refreshPromise = (async () => {
      if (await refreshCodexAuthTokenDirect(config, codexHome)) {
        return true;
      }
      return runCodexRefreshProbe(config, codexHome);
    })().finally(() => {
      codexTokenRefreshPromises.delete(refreshKey);
    });
  codexTokenRefreshPromises.set(refreshKey, refreshPromise);
  return refreshPromise;
};

const parseQuotaFailureSignal = (
  status: number,
  responseBody: string
): { shouldRotate: boolean; reason: string | null } => {
  if (!responseBody.trim()) {
    return { shouldRotate: false, reason: null };
  }
  const haystack = responseBody.toLowerCase();
  const matchedReason =
    [
      'insufficient_quota',
      'quota',
      'usage limit',
      'billing',
      'credit balance',
      'credits',
      'monthly usage',
      'spending limit',
    ].find(term => haystack.includes(term)) || null;
  if (!matchedReason) {
    return { shouldRotate: false, reason: null };
  }
  if (status !== 429 && status !== 403 && status !== 400) {
    return { shouldRotate: false, reason: null };
  }
  return { shouldRotate: true, reason: matchedReason };
};

const summarizeErrorBody = (responseBody: string): { errorCode?: string; errorType?: string } => {
  if (!responseBody.trim()) {
    return {};
  }
  try {
    const parsed = JSON.parse(responseBody) as {
      error?: { code?: unknown; type?: unknown };
    };
    const error = parsed?.error;
    return {
      errorCode: typeof error?.code === 'string' ? error.code : undefined,
      errorType: typeof error?.type === 'string' ? error.type : undefined,
    };
  } catch {
    return {};
  }
};

const resolveCodexBackendUrl = (requestUrl: string | undefined, config: ServiceConfig): URL => {
  const incoming = new URL(requestUrl || '/', 'http://model-proxy.local');
  const normalizedPath = incoming.pathname.replace(/^\/v1(?=\/|$)/, '') || '/';
  const baseUrl = config.codexBackendBaseUrl || 'https://chatgpt.com/backend-api/codex';
  const upstream = new URL(`${baseUrl.replace(/\/+$/, '')}${normalizedPath}`);
  incoming.searchParams.forEach((value, key) => upstream.searchParams.append(key, value));
  if (upstream.pathname === '/backend-api/codex/models' && !upstream.searchParams.has('client_version')) {
    upstream.searchParams.set('client_version', '0.129.0');
  }
  return upstream;
};

const handleCodexBackendProxyRequest = async (
  req: IncomingMessage,
  res: ServerResponse,
  body: Buffer,
  config: ServiceConfig,
  runtimeState: RuntimeState
) => {
  const upstreamUrl = resolveCodexBackendUrl(req.url, config);
  const retryableBody = body.length > 0 ? body.toString('utf8') : null;
  const fetchCodexBackend = async (token: string): Promise<globalThis.Response> => {
    const headers = stripHopByHopHeaders(req.headers);
    headers.set('Authorization', `Bearer ${token}`);
    return fetch(upstreamUrl, {
      method: req.method,
      headers,
      body:
        req.method === 'GET' || req.method === 'HEAD' || !retryableBody
          ? undefined
          : retryableBody,
    });
  };

  const codexHomes = resolveConfiguredCodexHomes(config);
  if (codexHomes.length === 0) {
    json(res, 502, {
      error: 'Bad Gateway',
      message: 'Codex auth token is unavailable for the model proxy.',
    });
    return;
  }

  const startIndex = normalizeActiveCodexHomeIndex(runtimeState, codexHomes.length);
  let activeIndex = startIndex;
  let upstream: globalThis.Response | null = null;
  let lastQuotaFailureReason: string | null = null;

  for (let attempts = 0; attempts < codexHomes.length; attempts += 1) {
    const activeHome = codexHomes[activeIndex] || codexHomes[0];
    let accessToken = resolveCodexAccessToken(config, activeHome);
    if (codexAccessTokenExpiresSoon(accessToken)) {
      await refreshCodexAuthToken(config, activeHome);
      accessToken = resolveCodexAccessToken(config, activeHome);
    }
    if (!accessToken) {
      json(res, 502, {
        error: 'Bad Gateway',
        message: `Codex auth token is unavailable for home ${activeHome}.`,
      });
      return;
    }

    try {
      upstream = await fetchCodexBackend(accessToken);
    } catch (error) {
      console.warn('[ModelProxy] Codex backend request failed', {
        codexHome: activeHome,
        message: error instanceof Error ? error.message : String(error),
        cause:
          error instanceof Error && 'cause' in error
            ? String((error as Error & { cause?: unknown }).cause)
            : null,
      });
      json(res, 502, {
        error: 'Bad Gateway',
        message: error instanceof Error ? error.message : 'Codex backend request failed.',
      });
      return;
    }

    if (upstream.status === 401) {
      const authFailureBody = await upstream.text().catch(() => '');
      const errorSummary = summarizeErrorBody(authFailureBody);
      console.warn('[ModelProxy] Codex backend rejected access token; refreshing and retrying', {
        codexHome: activeHome,
        status: upstream.status,
        ...errorSummary,
      });
      if (await refreshCodexAuthToken(config, activeHome)) {
        const refreshedAccessToken = resolveCodexAccessToken(config, activeHome);
        if (refreshedAccessToken) {
          try {
            upstream = await fetchCodexBackend(refreshedAccessToken);
          } catch (error) {
            json(res, 502, {
              error: 'Bad Gateway',
              message: error instanceof Error ? error.message : 'Codex backend retry failed.',
            });
            return;
          }
        } else {
          json(res, 502, {
            error: 'Bad Gateway',
            message: `Codex auth refresh did not produce an access token for home ${activeHome}.`,
          });
          return;
        }
      } else {
        json(res, 502, {
          error: 'Bad Gateway',
          message: `Codex auth refresh failed for home ${activeHome}; sign in again on the model proxy host.`,
        });
        return;
      }
    }

    if (!upstream) {
      break;
    }
    const quotaSignal = parseQuotaFailureSignal(
      upstream.status,
      await upstream.clone().text().catch(() => '')
    );
    if (!quotaSignal.shouldRotate) {
      runtimeState.activeCodexHomeIndex = activeIndex;
      break;
    }

    lastQuotaFailureReason = quotaSignal.reason;
    if (attempts >= codexHomes.length - 1) {
      runtimeState.activeCodexHomeIndex = activeIndex;
      break;
    }
    rotateActiveCodexHome(config, runtimeState, 'quota_exhausted', {
      codexHome: activeHome,
      status: upstream.status,
      quotaReason: quotaSignal.reason,
    });
    activeIndex = normalizeActiveCodexHomeIndex(runtimeState, codexHomes.length);
    upstream = null;
  }

  if (!upstream) {
    json(res, 429, {
      error: 'Too Many Requests',
      message: lastQuotaFailureReason
        ? `All configured Codex homes appear quota exhausted (${lastQuotaFailureReason}).`
        : 'No usable Codex home remained after rotation attempts.',
    });
    return;
  }

  res.statusCode = upstream.status;
  res.statusMessage = upstream.statusText;
  copyHeaders(upstream.headers, res);
  if (!upstream.body) {
    res.end();
    return;
  }

  const reader = upstream.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(Buffer.from(value));
    }
    res.end();
  } catch (error) {
    req.destroy(error instanceof Error ? error : undefined);
    res.destroy(error instanceof Error ? error : undefined);
  }
};

const handleCodexResponsesRequest = async (
  req: IncomingMessage,
  res: ServerResponse,
  body: Buffer,
  config: ServiceConfig
) => {
  let payload: Record<string, unknown>;
  try {
    payload = body.length ? (JSON.parse(body.toString('utf8')) as Record<string, unknown>) : {};
  } catch {
    json(res, 400, { error: 'Bad Request', message: 'Request body must be valid JSON.' });
    return;
  }

  const prompt = extractPromptText(payload);
  if (!prompt) {
    json(res, 400, { error: 'Bad Request', message: 'Responses request input is required.' });
    return;
  }

  const model =
    typeof payload.model === 'string' && payload.model.trim() ? payload.model.trim() : null;
  const responseId = `resp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  const outputItemId = `msg_${Date.now().toString(36)}`;
  const codexCliPath = config.codexCliPath || 'codex';
  const codexHome = config.codexHome || `${process.env.HOME}/.codex`;
  const env = {
    ...process.env,
    ...(config.codexExtraPath
      ? { PATH: `${config.codexExtraPath}:${process.env.PATH ?? ''}` }
      : {}),
    CODEX_HOME: codexHome,
  };
  const args = [
    'exec',
    '--skip-git-repo-check',
    '--json',
    '-c',
    'features.unified_exec=false',
    '-c',
    'tools.view_image=false',
    '-c',
    'model_reasoning_effort=high',
    '-c',
    'service_tier=fast',
    ...codexCliModelArgument(model),
    prompt,
  ];

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
  });
  sse(res, {
    type: 'response.created',
    response: {
      id: responseId,
      object: 'response',
      status: 'in_progress',
      model: model ?? 'codex',
      output: [],
    },
  });
  sse(res, {
    type: 'response.output_item.added',
    output_index: 0,
    item: {
      id: outputItemId,
      type: 'message',
      status: 'in_progress',
      role: 'assistant',
      content: [],
    },
  });
  sse(res, {
    type: 'response.content_part.added',
    item_id: outputItemId,
    output_index: 0,
    content_index: 0,
    part: { type: 'output_text', text: '' },
  });

  const child = spawn(codexCliPath, args, {
    cwd: process.cwd(),
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdoutBuffer = '';
  let stderrBuffer = '';
  let finalText = '';
  let codexError: string | null = null;
  let completed = false;

  const handleCodexJsonLine = (line: string) => {
    const event = parseJsonLine(line);
    if (!event) {
      return;
    }
    if (event.type === 'error' || event.type === 'turn.failed') {
      codexError = codexEventErrorMessage(event) || 'Codex turn failed.';
      return;
    }
    const item = event.item;
    if (event.type === 'item.completed' && item && typeof item === 'object') {
      const record = item as Record<string, unknown>;
      if (record.type === 'agent_message' && typeof record.text === 'string' && record.text) {
        finalText += record.text;
        sse(res, {
          type: 'response.output_text.delta',
          item_id: outputItemId,
          output_index: 0,
          content_index: 0,
          delta: record.text,
        });
      }
    }
  };

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    stdoutBuffer += chunk;
    const lines = stdoutBuffer.split(/\r?\n/);
    stdoutBuffer = lines.pop() ?? '';
    for (const line of lines) {
      handleCodexJsonLine(line);
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => {
    stderrBuffer += chunk;
  });
  child.on('error', error => {
    if (completed) return;
    completed = true;
    sse(res, {
      type: 'response.failed',
      response: { id: responseId, status: 'failed', error: { message: error.message } },
    });
    res.end();
  });
  child.on('close', code => {
    if (completed) return;
    completed = true;
    if (stdoutBuffer.trim()) {
      handleCodexJsonLine(stdoutBuffer.trim());
    }
    if (code === 0 && !codexError) {
      sse(res, {
        type: 'response.output_text.done',
        item_id: outputItemId,
        output_index: 0,
        content_index: 0,
        text: finalText,
      });
      sse(res, {
        type: 'response.content_part.done',
        item_id: outputItemId,
        output_index: 0,
        content_index: 0,
        part: { type: 'output_text', text: finalText },
      });
      sse(res, {
        type: 'response.output_item.done',
        output_index: 0,
        item: {
          id: outputItemId,
          type: 'message',
          status: 'completed',
          role: 'assistant',
          content: [{ type: 'output_text', text: finalText }],
        },
      });
      sse(res, {
        type: 'response.completed',
        response: {
          id: responseId,
          object: 'response',
          status: 'completed',
          model: model ?? 'codex',
          output: [
            {
              id: outputItemId,
              type: 'message',
              status: 'completed',
              role: 'assistant',
              content: [{ type: 'output_text', text: finalText }],
            },
          ],
        },
      });
      res.end('data: [DONE]\n\n');
      return;
    }
    sse(res, {
      type: 'response.failed',
      response: {
        id: responseId,
        status: 'failed',
        error: {
          message:
            codexError || stderrBuffer.trim() || `Codex exited with code ${code ?? 'unknown'}.`,
        },
      },
    });
    res.end();
  });
  req.on('aborted', () => {
    if (!completed) child.kill('SIGTERM');
  });
  res.on('close', () => {
    if (!completed && !res.writableEnded) {
      child.kill('SIGTERM');
    }
  });
};

const handleCodexModelsRequest = (res: ServerResponse) => {
  const modelIds = [
    'codex',
    'gpt-5.5',
    'gpt-5.4',
    'gpt-5.3-codex',
    'gpt-5.3-codex-spark',
    'gpt-5.2',
    'gpt-5.1-codex-max',
    'gpt-5.1-codex',
    'gpt-5.1-codex-mini',
    'gpt-5.1',
  ];
  json(res, 200, {
    object: 'list',
    data: modelIds.map(id => ({
      id,
      object: 'model',
      created: 0,
      owned_by: 'openai',
    })),
  });
};

const handleProxyRequest = async (
  req: IncomingMessage,
  res: ServerResponse,
  config: ServiceConfig,
  runtimeState: RuntimeState
) => {
  const requestStartedAt = Date.now();
  const dispatchId = singleHeader(req.headers, 'x-aglit-dispatch-id');
  const companyTier = singleHeader(req.headers, 'x-aglit-company-tier');
  res.on('finish', () => {
    if (req.url === '/health') {
      return;
    }
    console.log(
      JSON.stringify({
        event: 'model_proxy_request',
        method: req.method,
        url: req.url,
        statusCode: res.statusCode,
        dispatchId,
        companyTier,
        durationMs: Date.now() - requestStartedAt,
      })
    );
  });

  if (req.url === '/health') {
    json(res, 200, {
      ok: true,
      backend: config.backend ?? 'proxy',
      trustedWorkerPublicKeyFingerprint: trustedWorkerPublicKeyFingerprint(config),
    });
    return;
  }

  const body = await readBody(req);
  if (!config.allowUnsignedRequests) {
    const verification = verifyDispatch(req, body, config);
    if (!verification.ok) {
      console.warn('[ModelProxy] Dispatch verification failed', {
        dispatchId,
        message: verification.message,
        trustedWorkerPublicKeyFingerprint: trustedWorkerPublicKeyFingerprint(config),
      });
      json(res, verification.status, {
        error: 'Unauthorized',
        message: verification.message,
      });
      return;
    }
  }

  if (
    config.backend === 'codex' &&
    ((req.method === 'POST' &&
      (req.url === '/v1/responses' || req.url?.startsWith('/v1/responses?'))) ||
      (req.method === 'GET' &&
        (req.url === '/v1/models' || req.url?.startsWith('/v1/models?'))))
  ) {
    await handleCodexBackendProxyRequest(req, res, body, config, runtimeState);
    return;
  }

  if (!config.upstreamBaseUrl) {
    json(res, 502, {
      error: 'Bad Gateway',
      message: 'No upstream is configured for this model proxy route.',
    });
    return;
  }

  const upstreamUrl = new URL(req.url || '/', config.upstreamBaseUrl);
  const headers = stripHopByHopHeaders(req.headers);
  if (config.upstreamAuthorization) {
    headers.set('Authorization', config.upstreamAuthorization);
  }

  let upstream: globalThis.Response;
  try {
    upstream = await fetch(upstreamUrl, {
      method: req.method,
      headers,
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body,
    });
  } catch (error) {
    json(res, 502, {
      error: 'Bad Gateway',
      message: error instanceof Error ? error.message : 'Upstream request failed.',
    });
    return;
  }

  res.statusCode = upstream.status;
  res.statusMessage = upstream.statusText;
  copyHeaders(upstream.headers, res);
  if (!upstream.body) {
    res.end();
    return;
  }

  const reader = upstream.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      res.write(Buffer.from(value));
    }
    res.end();
  } catch (error) {
    req.destroy(error instanceof Error ? error : undefined);
    res.destroy(error instanceof Error ? error : undefined);
  }
};

export const createModelProxyServer = (config: ServiceConfig) => {
  const runtimeState: RuntimeState = {
    activeCodexHomeIndex: 0,
  };
  return http.createServer((req, res) => {
    void handleProxyRequest(req, res, config, runtimeState).catch(error => {
      console.error('[ModelProxy] Unhandled request failure:', error);
      if (!res.headersSent) {
        json(res, 500, { error: 'Internal Server Error' });
      } else {
        res.destroy(error instanceof Error ? error : undefined);
      }
    });
  });
};

export const loadConfigFromEnv = (env: NodeJS.ProcessEnv = process.env): ServiceConfig => {
  const backend = env.MODEL_PROXY_BACKEND === 'codex' ? 'codex' : 'proxy';
  const upstreamBaseUrl = env.MODEL_PROXY_UPSTREAM_BASE_URL?.trim() || null;
  if (backend === 'proxy' && !upstreamBaseUrl) {
    throw new Error('MODEL_PROXY_UPSTREAM_BASE_URL is required when MODEL_PROXY_BACKEND is proxy.');
  }

  return {
    host: env.MODEL_PROXY_HOST?.trim() || DEFAULT_HOST,
    port: Number.parseInt(env.MODEL_PROXY_PORT || String(DEFAULT_PORT), 10),
    upstreamBaseUrl: upstreamBaseUrl ? upstreamBaseUrl.replace(/\/+$/, '') : null,
    upstreamAuthorization: env.MODEL_PROXY_UPSTREAM_AUTHORIZATION?.trim() || null,
    backend,
    codexCliPath: env.MODEL_PROXY_CODEX_CLI_PATH?.trim() || 'codex',
    codexHome: env.MODEL_PROXY_CODEX_HOME?.trim() || `${process.env.HOME}/.codex`,
    codexHomes: (env.MODEL_PROXY_CODEX_HOMES || '')
      .split(pathDelimiter)
      .map(home => home.trim())
      .filter(Boolean),
    codexExtraPath: env.MODEL_PROXY_CODEX_EXTRA_PATH?.trim() || null,
    codexBackendBaseUrl:
      env.MODEL_PROXY_CODEX_BACKEND_BASE_URL?.trim() || 'https://chatgpt.com/backend-api/codex',
    codexRefreshTokenUrl:
      env.MODEL_PROXY_CODEX_REFRESH_TOKEN_URL?.trim() ||
      env.CODEX_REFRESH_TOKEN_URL_OVERRIDE?.trim() ||
      CODEX_REFRESH_TOKEN_URL,
    codexRefreshTimeoutMs: Number.parseInt(
      env.MODEL_PROXY_CODEX_REFRESH_TIMEOUT_MS || String(CODEX_REFRESH_TIMEOUT_MS),
      10
    ),
    allowUnsignedRequests: env.MODEL_PROXY_ALLOW_UNSIGNED_REQUESTS === '1',
    trustedWorkerPublicKey: env.MODEL_PROXY_TRUSTED_WORKER_PUBLIC_KEY?.trim() || undefined,
  };
};

const isEntrypoint = (): boolean => {
  const scriptPath = process.argv[1];
  if (!scriptPath) {
    return false;
  }
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(scriptPath);
  } catch {
    return import.meta.url === `file://${scriptPath}`;
  }
};

if (isEntrypoint()) {
  const config = loadConfigFromEnv();
  const server = createModelProxyServer(config);
  server.listen(config.port, config.host, () => {
    console.log(
      `[ModelProxy] Listening on http://${config.host}:${config.port} backend=${config.backend ?? 'proxy'}`
    );
  });
}
