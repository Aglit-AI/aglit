import { managedImageRequest, collectManagedImage, ImageStreamFailure } from './managed-image.js';
import {
  createHash,
  createPublicKey,
  timingSafeEqual,
  verify as verifySignature,
} from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  lstatSync,
  openSync,
  fstatSync,
  closeSync,
  constants,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { once } from 'node:events';
import http, { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
import http2 from 'node:http2';
import https from 'node:https';
import { delimiter as pathDelimiter, dirname, join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { homedir } from 'node:os';
import { createPoolLoad, selectAccountIndex, accountRetryAt, accountAffinity } from '@aglit-ai/runtime-api/provider/account-pool';
import type { OAuthProxyProvider, startOAuthProxyLibrary } from './oauth-proxy-library.js';
import {
  buildNativeBrowserDispatch, isNativeBrowserNamespace, NATIVE_BROWSER_IDENTITY_PATH,
  NATIVE_BROWSER_SIGNATURE_VERSION, NATIVE_BROWSER_SITE_STATUS_PATH,
  validNativeBrowserScope, validateNativeBrowserRequest, nativeBrowserContextDeadline,
  type NativeBrowserScope,
} from './native-browser-relay-contract.js';
import {
  claimNativeBrowserNonce, nativeBrowserStateKey, pinNativeBrowserAccount,
  type NativeBrowserAccountPin,
} from './native-browser-relay-state.js';
import {
  addGlmFallbackSpendUsd,
  estimateGlmFallbackCostUsd,
  forwardGlmFallback,
  GLM_FALLBACK_EXPIRES_AT,
  GLM_FALLBACK_MODEL,
  GLM_FALLBACK_SPEND_LIMIT_USD,
  GROK_FALLBACK_MODEL,
  isGlmFallbackExpired,
  isGlmFallbackSpendAvailable,
  readGlmFallbackSpendUsd,
  resolveGlmFallbackSpendLimitUsd,
  type GlmFallbackConfig,
} from './glm-fallback.js';
import {
  collectCodexCustomToolNames,
  sanitizeCodexResponsesBody,
  wrapUpstreamResponseForCodexMcp,
} from './sanitize-codex-responses.js';
import {
  buildCanonicalDispatch,
  TEAM_POOL_SIGNATURE_VERSION,
  type LocalModelSessionGrant,
} from './local-model-dispatch-contract.js';
import { recordTeamTokens, teamQuotaRetryAfterSeconds, teamTokensUsed } from './team-pool-quota.js';
export {
  buildCanonicalDispatch,
  buildLocalModelDispatchSigningInput,
} from './local-model-dispatch-contract.js';
export type {
  CanonicalModelDispatchInput,
  LocalModelDispatchSigningInput,
  LocalModelSessionGrant,
} from './local-model-dispatch-contract.js';

export type LocalModelAccountOwners = Record<
  string,
  { codex: Record<string, string>; grok: Record<string, string> }
>;

type ServiceConfig = GlmFallbackConfig & {
  host: string;
  port: number;
  http2Port?: number;
  upstreamBaseUrl: string | null;
  upstreamAuthorization: string | null;
  backend?: 'proxy' | 'codex';
  codexCliPath?: string;
  codexHome?: string;
  codexHomes?: string[];
  codexAccountHomes?: Record<string, string>;
  codexAccountPools?: Record<string, string[]>;
  localAccountOwners?: LocalModelAccountOwners;
  /** Held native Windows guest proof; never loaded from environment or JSON.
   * It proves private OS custody only. Signed local session grants still authorize dispatch. */
  verifyProtectedLocalAccountHome?: (home: string) => string | null;
  localSignerPublicKey?: string;
  resolveLocalSessionGrant?: (grantId: string) => LocalModelSessionGrant | null;
  localAccountScoped?: boolean;
  /** Native guest capability only; never decoded from environment or HTTP. */
  localCodexRefresh?: { home: string; refresh(): Promise<boolean> };
  localCodexModels?: string[];
  /** Native-only capability, bound to one protected owner/account. Never loaded
   * from environment, JSON configuration, request headers or a public catalog. */
  localOAuthAccount?: {
    ownerId: string; accountId: string; provider: OAuthProxyProvider;
    library: Pick<Awaited<ReturnType<typeof startOAuthProxyLibrary>>, 'dispatch'>;
  };
  grokApiBaseUrl?: string;
  grokHome?: string;
  grokHomes?: string[];
  grokAccountHomes?: Record<string, string>;
  teamGatewayKeys?: Record<string, Record<string, string>>;
  teamClaudeCommands?: Record<string, string>;
  teamGeminiCommands?: Record<string, string>;
  teamGrokHomes?: Record<string, Array<{ home: string; accountId: string }>>;
  grokOAuthTokenUrl?: string;
  grokOAuthClientId?: string;
  grokApiKey?: string | null;
  codexExtraPath?: string | null;
  codexBackendBaseUrl?: string;
  codexClientVersion?: string;
  codexRefreshTokenUrl?: string;
  codexRefreshTimeoutMs?: number;
  codexRefreshProbeEnabled?: boolean;
  codexHomeFailureCooldownMs?: number;
  codexRetryAfterQuotaRotation?: boolean;
  codexDisableFastPriorityServiceTier?: boolean;
  codexForceReasoningEffort?: string | null;
  responsesStatefulRewriteEnabled?: boolean;
  codexResponsesCompactThresholdTokens?: number | null;
  requestLogPath?: string | null;
  requestLogMaxBytes?: number;
  requestLogMaxFiles?: number;
  responsesTransportCacheDir?: string | null;
  hourlyTokenLimit?: number | null;
  weeklyTokenLimit?: number | null;
  allowUnsignedRequests?: boolean;
  trustedWorkerPublicKey?: string;
  nativeBrowserStateDir?: string;
  /** Aglit Account Pool ids served only to Worker-signed team-v1 dispatches. */
  teamPoolIds?: string[];
  teamUsagePath?: string;
};

type CodexHomeFailureKind = 'auth_unusable' | 'quota_exhausted';

type CodexHomeFailure = {
  kind: CodexHomeFailureKind;
  retryAfterMs: number;
  status?: number;
  reason?: string;
};

type StickyHomeAssignment = {
  home: string;
  poolId: string;
};

type StickyProviderAssignment = 'codex' | 'grok' | 'glm';

const DEFAULT_LOCAL_CODEX_MODELS = ['gpt-6.1-sol'];

type RuntimeState = {
  localDispatchNonces: Map<string, number>;
  activeCodexHomeIndex: number;
  activeCodexHomeIndexesByPool: Map<string, number>;
  nextCodexHomeIndexesByPool: Map<string, number>;
  stickyHomesByAffinity: Map<string, StickyHomeAssignment>;
  stickyProviderByAffinity: Map<string, StickyProviderAssignment>;
  codexHomeFailures: Map<string, CodexHomeFailure>;
  responsesContinuations: Map<string, ResponsesContinuationState>;
  responsesTransportBodies: Map<string, ResponsesTransportBodyState>;
  responsesTransportCacheDir?: string | null;
  usageEvents: UsageEvent[];
};

type ResponsesTransportBodyState = {
  bodySha256: string;
  input: unknown[];
  previousBodySha256?: string;
  previousInput?: unknown[];
  updatedAtMs: number;
};

type ResponsesContinuationState = {
  responseId: string;
  inputItemJsons: string[];
  outputItemJsons: string[];
  updatedAtMs: number;
};

type ModelUsageMetrics = {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  cachedInputTokens: number | null;
  reasoningOutputTokens: number | null;
};

type UsageEvent = {
  atMs: number;
  statusCode: number;
  authenticatedUserEmail: string | null;
  authenticatedUserId: string | null;
  companyId: string | null;
  companyTier: string | null;
  deviceId: string | null;
  workspaceId: string | null;
  sessionId: string | null;
  requestedModel: string | null;
  routedModel?: string | null;
  usage: ModelUsageMetrics;
};

type UsageAggregate = {
  windowMs: number;
  since: string;
  until: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cachedInputTokens: number;
  reasoningOutputTokens: number;
  limit: number | null;
  remaining: number | null;
};

type CodexPoolResolution = {
  requestedPoolId: string | null;
  poolId: string;
  fallbackApplied: boolean;
  accountIds: string[];
  homes: string[];
};

type ResponseMetrics = {
  responseByteLength: number;
  firstResponseByteAtMs: number | null;
  lastResponseChunkAtMs: number | null;
  maxResponseChunkGapMs: number;
  sseEventCount: number;
  responseCompleted: boolean;
  responseTerminal: boolean;
  responseError: { code: string | null; message: string } | null;
  responseId: string | null;
  outputItemJsons: string[] | null;
  usage: ModelUsageMetrics | null;
  textSample: string;
  sseRemainder: string;
};

type ResponsesContinuationRewrite = {
  enabled: boolean;
  key: string | null;
  applied: boolean;
  reason: string | null;
  previousResponseIdPrefix: string | null;
  originalInputItems: number | null;
  rewrittenInputItems: number | null;
  storeForced: boolean;
};

type ResponsesContinuationCapture = {
  key: string;
  originalInputItemJsons: string[];
} | null;

type ResponsesContinuationMetadata = {
  authenticatedUserEmail: string | null;
  deviceId: string | null;
  sessionId: string | null;
  poolId: string;
  codexHome: string;
};

type ResponsesContinuationContext = {
  originalBody: Buffer;
  metadata: Omit<ResponsesContinuationMetadata, 'codexHome'>;
  rewrite: ResponsesContinuationRewrite;
  capture: ResponsesContinuationCapture;
};

type ServiceTierRewrite = {
  enabled: boolean;
  applied: boolean;
  originalServiceTier: string | null;
  forwardedServiceTier: string | null;
  reason: string | null;
};

type ReasoningEffortRewrite = {
  enabled: boolean;
  applied: boolean;
  originalReasoningEffort: string | null;
  forwardedReasoningEffort: string | null;
  reason: string | null;
};

type ResponsesCompactionRewrite = {
  enabled: boolean;
  applied: boolean;
  thresholdTokens: number | null;
  reason: string;
};

type UpstreamAttemptMetrics = {
  codexSessionHeader?: boolean;
  upstreamAttempts: number;
  codexHomeAttempts: number;
  codexHome: string | null;
  codexHomePoolSize: number | null;
  retriedAfter401: boolean;
  rotatedAfterQuota: boolean;
  routedModel: string | null;
  fallbackProvider: string | null;
};

type ModelRequestShape = {
  bodySha256: string | null;
  topLevelKeys: string[];
  inputKind: string | null;
  inputItems: number | null;
  messageItems: number;
  reasoningItems: number;
  functionCallItems: number;
  functionCallOutputItems: number;
  toolResultItems: number;
  otherItems: number;
  maxInputItemBytes: number | null;
  totalInputItemBytes: number | null;
  previousResponseIdPresent: boolean;
  previousResponseIdPrefix: string | null;
  instructionsBytes: number | null;
  toolsCount: number | null;
  toolTypes: string[];
  includeCount: number | null;
  stream: boolean | null;
  store: boolean | null;
  parallelToolCalls: boolean | null;
  promptCacheKeyPresent: boolean;
};

const DEFAULT_PORT = 49280;
const DEFAULT_HTTP2_PORT = 49282;
const DEFAULT_HOST = '127.0.0.1';
// Node otherwise rejects new streams with NGHTTP2_ENHANCE_YOUR_CALM after a
// shared HTTP/2 session accounts for 10 MB. This is a trusted, signed service
// transport carrying long-lived model streams, so use the largest session
// allowance that can still be represented exactly in JavaScript bytes. This
// removes the accidental transport-size ceiling without limiting a request.
export const MODEL_PROXY_HTTP2_MAX_SESSION_MEMORY_MB = Math.floor(
  Number.MAX_SAFE_INTEGER / 1_000_000
);
const DISPATCH_SIGNATURE_TOLERANCE_SECONDS = 300;
const CODEX_OAUTH_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
const CODEX_REFRESH_TOKEN_URL = 'https://auth.openai.com/oauth/token';
const CODEX_CHATGPT_BASE_URL = 'https://chatgpt.com';
const CODEX_REFRESH_TIMEOUT_MS = 30_000;
const CODEX_HOME_FAILURE_COOLDOWN_MS = 30 * 60 * 1000;
const STATUS_UPSTREAM_TIMEOUT_MS = 10_000;
const HOUR_MS = 60 * 60 * 1000;
const WEEK_MS = 7 * 24 * HOUR_MS;
const RESPONSES_CONTINUATION_TTL_MS = 24 * HOUR_MS;
const MAX_RESPONSES_CONTINUATIONS = 10_000;
const RESPONSES_TRANSPORT_BODY_TTL_MS = HOUR_MS;
const MAX_RESPONSES_TRANSPORT_BODIES = 128;
const DEFAULT_REQUEST_LOG_MAX_BYTES = 50 * 1024 * 1024;
const DEFAULT_REQUEST_LOG_MAX_FILES = 5;
// Same SPKI as REMOTE_WORKER_IDENTITY_PUBLIC_KEY in the desktop verifier.
// Dispatch verification always trusts this key. Service config may add a test key.
const TRUSTED_WORKER_PUBLIC_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAoeWRN/V9J6sBqpQY2taCQ1kVfr1+bSYy16tApg04EPTzmjMXYHbsbjFj4/yIsE40CxN+ZmbpaPESkTOXz+Q72acmJ8pO6VJMr2kzIumzjuyn+vb3GsLbCdgnFyWg9Wfnqjs0KLc43nGfem/h9M0HfWDRqL1F/QswCdfFq5POKOzagTR9BdFH1DmlFLbzF5elbhtPmKwz9yWJRMUKFO7LCY/5PRVHpburW/wLE/rqhFsLT/6BX1CWApGCOOcH/fHD2TTrdkkK7Hdfrh2cd7w57vHPA4UD4KD80k+YWbMVUsSPwXfYk2SYL3Kddd6FfxCx04TRZYfaTcKzkTUYDmgYJwIDAQAB';
const codexTokenRefreshPromises = new Map<string, Promise<boolean>>();

const isNativeCodexRelayPath = (pathname: string): boolean =>
  pathname.startsWith('/backend-api/codex/') ||
  pathname.startsWith('/ps/') ||
  pathname.startsWith('/api/codex/') ||
  pathname.startsWith('/codex/');

const isCodexResponsesWebSocketRelayPath = (pathname: string): boolean =>
  pathname === '/v1/responses' || pathname === '/responses';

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
  createHash('sha256')
    .update(Buffer.from(trustedWorkerPublicKey(config), 'base64'))
    .digest('hex');

const readBody = async (req: IncomingMessage): Promise<Buffer> => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
};

type ResponsesTransportDecodeResult =
  | { ok: true; body: Buffer; mode: 'none' | 'full' | 'delta' }
  | { ok: false; status: 409; message: string };

const responsesTransportCacheKey = (deviceId: string, promptCacheKey: string): string =>
  bodySha256Hex(Buffer.from(`${deviceId}\n${promptCacheKey}`));

const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/;

const persistedResponsesTransportBodyPath = (
  runtimeState: Pick<RuntimeState, 'responsesTransportCacheDir'>,
  key: string,
  bodySha256: string
): string | null => {
  const cacheDir = runtimeState.responsesTransportCacheDir?.trim();
  if (!cacheDir || !SHA256_HEX_PATTERN.test(key) || !SHA256_HEX_PATTERN.test(bodySha256)) {
    return null;
  }
  return join(cacheDir, key, `${bodySha256}.json`);
};

const loadPersistedResponsesTransportBody = (
  runtimeState: Pick<RuntimeState, 'responsesTransportBodies' | 'responsesTransportCacheDir'>,
  key: string,
  bodySha256: string
): ResponsesTransportBodyState | null => {
  const cachePath = persistedResponsesTransportBodyPath(runtimeState, key, bodySha256);
  if (!cachePath) return null;
  try {
    const body = readFileSync(cachePath);
    if (bodySha256Hex(body) !== bodySha256) {
      console.warn('[ModelProxy] Ignoring corrupt persisted Responses transport body', {
        key,
        bodySha256,
      });
      return null;
    }
    const parsed = safeJsonParse(body);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const input = (parsed as Record<string, unknown>).input;
    if (!Array.isArray(input)) return null;
    const state: ResponsesTransportBodyState = {
      bodySha256,
      input,
      updatedAtMs: statSync(cachePath).mtimeMs,
    };
    runtimeState.responsesTransportBodies.delete(key);
    runtimeState.responsesTransportBodies.set(key, state);
    return state;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn('[ModelProxy] Failed to load persisted Responses transport body', {
        key,
        bodySha256,
        message: error instanceof Error ? error.message : String(error),
      });
    }
    return null;
  }
};

const persistResponsesTransportBody = (
  runtimeState: Pick<RuntimeState, 'responsesTransportCacheDir'>,
  key: string,
  bodySha256: string,
  body: Buffer
): void => {
  const cachePath = persistedResponsesTransportBodyPath(runtimeState, key, bodySha256);
  if (!cachePath || existsSync(cachePath)) return;
  const cacheKeyDir = dirname(cachePath);
  const temporaryPath = `${cachePath}.tmp-${process.pid}-${Date.now()}`;
  try {
    mkdirSync(cacheKeyDir, { recursive: true });
    writeFileSync(temporaryPath, body, { flag: 'wx' });
    renameSync(temporaryPath, cachePath);
  } catch (error) {
    try {
      unlinkSync(temporaryPath);
    } catch {
      // The temporary file may not have been created.
    }
    console.warn('[ModelProxy] Failed to persist Responses transport body', {
      key,
      bodySha256,
      message: error instanceof Error ? error.message : String(error),
    });
  }
};

const prunePersistedResponsesTransportBodies = (
  runtimeState: Pick<RuntimeState, 'responsesTransportCacheDir'>,
  key: string,
  retainedBodySha256s: Array<string | undefined>
): void => {
  const cacheDir = runtimeState.responsesTransportCacheDir?.trim();
  if (!cacheDir || !SHA256_HEX_PATTERN.test(key)) return;
  const retainedNames = new Set(
    retainedBodySha256s
      .filter((value): value is string => Boolean(value && SHA256_HEX_PATTERN.test(value)))
      .map(value => `${value}.json`)
  );
  try {
    for (const name of readdirSync(join(cacheDir, key))) {
      if (!/^[a-f0-9]{64}\.json$/.test(name) || retainedNames.has(name)) continue;
      unlinkSync(join(cacheDir, key, name));
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn('[ModelProxy] Failed to prune persisted Responses transport bodies', {
        key,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
};

const rememberResponsesTransportBody = (
  runtimeState: Pick<RuntimeState, 'responsesTransportBodies' | 'responsesTransportCacheDir'>,
  key: string,
  bodySha256: string,
  input: unknown[],
  body: Buffer
): void => {
  const now = Date.now();
  const current = runtimeState.responsesTransportBodies.get(key);
  runtimeState.responsesTransportBodies.delete(key);
  for (const [candidateKey, state] of runtimeState.responsesTransportBodies) {
    if (now - state.updatedAtMs > RESPONSES_TRANSPORT_BODY_TTL_MS) {
      runtimeState.responsesTransportBodies.delete(candidateKey);
    }
  }
  while (runtimeState.responsesTransportBodies.size >= MAX_RESPONSES_TRANSPORT_BODIES) {
    const oldestKey = runtimeState.responsesTransportBodies.keys().next().value as
      | string
      | undefined;
    if (!oldestKey) break;
    runtimeState.responsesTransportBodies.delete(oldestKey);
  }
  const nextState: ResponsesTransportBodyState = {
    bodySha256,
    input,
    previousBodySha256:
      current?.bodySha256 === bodySha256 ? current.previousBodySha256 : current?.bodySha256,
    previousInput: current?.bodySha256 === bodySha256 ? current.previousInput : current?.input,
    updatedAtMs: now,
  };
  runtimeState.responsesTransportBodies.set(key, nextState);
  persistResponsesTransportBody(runtimeState, key, bodySha256, body);
  prunePersistedResponsesTransportBodies(runtimeState, key, [
    nextState.bodySha256,
    nextState.previousBodySha256,
  ]);
};

export const decodeResponsesTransportBody = (
  headers: IncomingMessage['headers'],
  wireBody: Buffer,
  runtimeState: Pick<RuntimeState, 'responsesTransportBodies' | 'responsesTransportCacheDir'>
): ResponsesTransportDecodeResult => {
  const mode = singleHeader(headers, 'x-aglit-responses-transport');
  if (mode !== 'full-v1' && mode !== 'delta-v1') {
    return { ok: true, body: wireBody, mode: 'none' };
  }
  const providedKey = singleHeader(headers, 'x-aglit-responses-cache-key');
  const signedBodySha256 = singleHeader(headers, 'x-aglit-body-sha256');
  const deviceId = singleHeader(headers, 'x-aglit-device-id');
  if (!providedKey || !signedBodySha256 || !deviceId) {
    return { ok: false, status: 409, message: 'Responses delta transport headers are incomplete.' };
  }

  if (mode === 'full-v1') {
    const parsed = safeJsonParse(wireBody);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, status: 409, message: 'Responses delta full body is not a JSON object.' };
    }
    const record = parsed as Record<string, unknown>;
    const promptCacheKey = stringField(record.prompt_cache_key);
    if (!promptCacheKey || !Array.isArray(record.input)) {
      return { ok: false, status: 409, message: 'Responses delta full body is not cacheable.' };
    }
    if (responsesTransportCacheKey(deviceId, promptCacheKey) !== providedKey) {
      return { ok: false, status: 409, message: 'Responses delta cache key does not match body.' };
    }
    rememberResponsesTransportBody(
      runtimeState,
      providedKey,
      signedBodySha256,
      record.input,
      wireBody
    );
    return { ok: true, body: wireBody, mode: 'full' };
  }

  const envelope = safeJsonParse(wireBody);
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    return { ok: false, status: 409, message: 'Responses delta envelope is not a JSON object.' };
  }
  const delta = envelope as Record<string, unknown>;
  const baseBodySha256 = stringField(delta.base_body_sha256);
  const inputPrefixItems = numberField(delta.input_prefix_items);
  const inputSuffix = delta.input_suffix;
  const bodyFields = delta.body;
  const cachedInMemory = runtimeState.responsesTransportBodies.get(providedKey);
  const cached =
    cachedInMemory?.bodySha256 === baseBodySha256 ||
    cachedInMemory?.previousBodySha256 === baseBodySha256
      ? cachedInMemory
      : baseBodySha256
        ? loadPersistedResponsesTransportBody(runtimeState, providedKey, baseBodySha256)
        : null;
  const baseInput =
    cached?.bodySha256 === baseBodySha256
      ? cached.input
      : cached?.previousBodySha256 === baseBodySha256
        ? cached.previousInput
        : null;
  if (
    !cached ||
    !baseInput ||
    !baseBodySha256 ||
    inputPrefixItems === null ||
    !Number.isInteger(inputPrefixItems) ||
    inputPrefixItems < 0 ||
    inputPrefixItems > baseInput.length ||
    !Array.isArray(inputSuffix) ||
    !bodyFields ||
    typeof bodyFields !== 'object' ||
    Array.isArray(bodyFields)
  ) {
    return { ok: false, status: 409, message: 'Responses delta base is unavailable.' };
  }
  const reconstructedRecord: Record<string, unknown> & { input: unknown[] } = {
    ...(bodyFields as Record<string, unknown>),
    input: [...baseInput.slice(0, inputPrefixItems), ...inputSuffix],
  };
  const promptCacheKey = stringField(reconstructedRecord.prompt_cache_key);
  if (!promptCacheKey || responsesTransportCacheKey(deviceId, promptCacheKey) !== providedKey) {
    return { ok: false, status: 409, message: 'Responses delta cache key does not match body.' };
  }
  const reconstructedBody = Buffer.from(JSON.stringify(reconstructedRecord));
  if (bodySha256Hex(reconstructedBody) !== signedBodySha256) {
    return { ok: false, status: 409, message: 'Responses delta reconstruction hash mismatch.' };
  }
  rememberResponsesTransportBody(
    runtimeState,
    providedKey,
    signedBodySha256,
    reconstructedRecord.input,
    reconstructedBody
  );
  return { ok: true, body: reconstructedBody, mode: 'delta' };
};

const bodySha256Hex = (body: Buffer): string => {
  return createHash('sha256').update(body).digest('hex');
};

const safeJsonParse = (body: Buffer): unknown => {
  if (body.length === 0) {
    return null;
  }
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    return null;
  }
};

const stableJsonStringify = (value: unknown): string => JSON.stringify(value);

const stringField = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;

const numberField = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

const summarizeModelRequestBody = (
  body: Buffer
): {
  model: string | null;
  reasoningEffort: string | null;
  serviceTier: string | null;
  shape: ModelRequestShape | null;
} => {
  const parsed = safeJsonParse(body);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { model: null, reasoningEffort: null, serviceTier: null, shape: null };
  }
  const record = parsed as Record<string, unknown>;
  const reasoning =
    record.reasoning && typeof record.reasoning === 'object' && !Array.isArray(record.reasoning)
      ? (record.reasoning as Record<string, unknown>)
      : null;
  const inputItems = Array.isArray(record.input) ? record.input : null;
  const inputItemKinds = inputItems?.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return typeof item;
    }
    return stringField((item as Record<string, unknown>).type) ?? 'object';
  });
  const inputItemByteLengths = inputItems?.map(item => Buffer.byteLength(JSON.stringify(item)));
  const tools = Array.isArray(record.tools) ? record.tools : null;
  const include = Array.isArray(record.include) ? record.include : null;
  const previousResponseId = stringField(record.previous_response_id);
  const shape: ModelRequestShape = {
    bodySha256: bodySha256Hex(body),
    topLevelKeys: Object.keys(record).sort(),
    inputKind: Array.isArray(record.input)
      ? 'array'
      : record.input === null
        ? 'null'
        : typeof record.input,
    inputItems: inputItems?.length ?? null,
    messageItems: inputItemKinds?.filter(kind => kind === 'message').length ?? 0,
    reasoningItems: inputItemKinds?.filter(kind => kind === 'reasoning').length ?? 0,
    functionCallItems: inputItemKinds?.filter(kind => kind === 'function_call').length ?? 0,
    functionCallOutputItems:
      inputItemKinds?.filter(kind => kind === 'function_call_output').length ?? 0,
    toolResultItems:
      inputItemKinds?.filter(kind => kind === 'tool_result' || kind === 'tool_output').length ?? 0,
    otherItems:
      inputItemKinds?.filter(
        kind =>
          kind !== 'message' &&
          kind !== 'reasoning' &&
          kind !== 'function_call' &&
          kind !== 'function_call_output' &&
          kind !== 'tool_result' &&
          kind !== 'tool_output'
      ).length ?? 0,
    maxInputItemBytes:
      inputItemByteLengths && inputItemByteLengths.length > 0
        ? Math.max(...inputItemByteLengths)
        : null,
    totalInputItemBytes:
      inputItemByteLengths && inputItemByteLengths.length > 0
        ? inputItemByteLengths.reduce((sum, value) => sum + value, 0)
        : null,
    previousResponseIdPresent: Boolean(previousResponseId),
    previousResponseIdPrefix: previousResponseId ? previousResponseId.slice(0, 16) : null,
    instructionsBytes:
      typeof record.instructions === 'string' ? Buffer.byteLength(record.instructions) : null,
    toolsCount: tools?.length ?? null,
    toolTypes: (tools ?? [])
      .map(tool =>
        tool && typeof tool === 'object' && !Array.isArray(tool)
          ? stringField((tool as Record<string, unknown>).type)
          : null
      )
      .filter((value): value is string => Boolean(value))
      .slice(0, 20),
    includeCount: include?.length ?? null,
    stream: typeof record.stream === 'boolean' ? record.stream : null,
    store: typeof record.store === 'boolean' ? record.store : null,
    parallelToolCalls:
      typeof record.parallel_tool_calls === 'boolean' ? record.parallel_tool_calls : null,
    promptCacheKeyPresent: Boolean(stringField(record.prompt_cache_key)),
  };
  return {
    model: stringField(record.model),
    reasoningEffort:
      stringField(record.reasoning_effort) ??
      stringField(record.model_reasoning_effort) ??
      stringField(reasoning?.effort),
    serviceTier: stringField(record.service_tier),
    shape,
  };
};

const createResponseMetrics = (): ResponseMetrics => ({
  responseByteLength: 0,
  firstResponseByteAtMs: null,
  lastResponseChunkAtMs: null,
  maxResponseChunkGapMs: 0,
  sseEventCount: 0,
  responseCompleted: false,
  responseTerminal: false,
  responseError: null,
  responseId: null,
  outputItemJsons: null,
  usage: null,
  textSample: '',
  sseRemainder: '',
});

const createUpstreamAttemptMetrics = (): UpstreamAttemptMetrics => ({
  upstreamAttempts: 0,
  codexHomeAttempts: 0,
  codexHome: null,
  codexHomePoolSize: null,
  retriedAfter401: false,
  rotatedAfterQuota: false,
  routedModel: null,
  fallbackProvider: null,
});

const emptyUsageAggregate = (
  now: number,
  windowMs: number,
  limit: number | null
): UsageAggregate => ({
  windowMs,
  since: new Date(now - windowMs).toISOString(),
  until: new Date(now).toISOString(),
  requests: 0,
  inputTokens: 0,
  outputTokens: 0,
  totalTokens: 0,
  cachedInputTokens: 0,
  reasoningOutputTokens: 0,
  limit,
  remaining: limit === null ? null : limit,
});

const pruneUsageEvents = (state: RuntimeState, now: number): void => {
  const cutoff = now - WEEK_MS;
  if (state.usageEvents.length === 0 || state.usageEvents[0].atMs >= cutoff) {
    return;
  }
  state.usageEvents = state.usageEvents.filter(event => event.atMs >= cutoff);
};

const recordUsageEvent = (state: RuntimeState, event: UsageEvent): void => {
  pruneUsageEvents(state, event.atMs);
  state.usageEvents.push(event);
};

const aggregateUsageEvents = (
  state: RuntimeState,
  now: number,
  windowMs: number,
  limit: number | null
): UsageAggregate => {
  const aggregate = emptyUsageAggregate(now, windowMs, limit);
  const cutoff = now - windowMs;
  for (const event of state.usageEvents) {
    if (event.atMs < cutoff) {
      continue;
    }
    aggregate.requests += 1;
    aggregate.inputTokens += event.usage.inputTokens ?? 0;
    aggregate.outputTokens += event.usage.outputTokens ?? 0;
    aggregate.totalTokens += event.usage.totalTokens ?? 0;
    aggregate.cachedInputTokens += event.usage.cachedInputTokens ?? 0;
    aggregate.reasoningOutputTokens += event.usage.reasoningOutputTokens ?? 0;
  }
  aggregate.remaining = limit === null ? null : Math.max(0, limit - aggregate.totalTokens);
  return aggregate;
};

const configuredPositiveNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;

const configuredPositiveInteger = (
  value: string | undefined,
  fallback: number,
  min = 1
): number => {
  const parsed = Number.parseInt(value || '', 10);
  return Number.isFinite(parsed) && parsed >= min ? parsed : fallback;
};

const rotateRequestLogIfNeeded = (
  logPath: string,
  nextLineBytes: number,
  maxBytes: number,
  maxFiles: number
): void => {
  if (maxBytes <= 0 || maxFiles <= 0 || !existsSync(logPath)) {
    return;
  }
  let currentBytes = 0;
  try {
    currentBytes = statSync(logPath).size;
  } catch {
    return;
  }
  if (currentBytes + nextLineBytes <= maxBytes) {
    return;
  }
  const oldestPath = `${logPath}.${maxFiles}`;
  try {
    unlinkSync(oldestPath);
  } catch {
    // Missing old rotated logs are normal.
  }
  for (let index = maxFiles - 1; index >= 1; index -= 1) {
    const source = `${logPath}.${index}`;
    const target = `${logPath}.${index + 1}`;
    if (!existsSync(source)) {
      continue;
    }
    renameSync(source, target);
  }
  renameSync(logPath, `${logPath}.1`);
};

const writeRequestLog = (config: ServiceConfig, record: Record<string, unknown>): void => {
  const logPath = config.requestLogPath?.trim();
  if (!logPath) {
    return;
  }
  const line = `${JSON.stringify(record)}\n`;
  try {
    mkdirSync(dirname(logPath), { recursive: true });
    rotateRequestLogIfNeeded(
      logPath,
      Buffer.byteLength(line),
      config.requestLogMaxBytes ?? DEFAULT_REQUEST_LOG_MAX_BYTES,
      config.requestLogMaxFiles ?? DEFAULT_REQUEST_LOG_MAX_FILES
    );
    appendFileSync(logPath, line, 'utf8');
  } catch (error) {
    console.warn('[ModelProxy] Failed to write request log', {
      logPath,
      message: error instanceof Error ? error.message : String(error),
    });
  }
};

const defaultResponsesContinuationRewrite = (enabled: boolean): ResponsesContinuationRewrite => ({
  enabled,
  key: null,
  applied: false,
  reason: enabled ? 'not_evaluated' : 'disabled',
  previousResponseIdPrefix: null,
  originalInputItems: null,
  rewrittenInputItems: null,
  storeForced: false,
});

const responseContinuationKey = (
  bodyRecord: Record<string, unknown>,
  metadata: ResponsesContinuationMetadata
): string | null => {
  const promptCacheKey = stringField(bodyRecord.prompt_cache_key);
  if (promptCacheKey) {
    return `pool:${metadata.poolId}:home:${metadata.codexHome}:prompt:${promptCacheKey}`;
  }
  const model = stringField(bodyRecord.model);
  const instructions = typeof bodyRecord.instructions === 'string' ? bodyRecord.instructions : '';
  const tools = Array.isArray(bodyRecord.tools) ? bodyRecord.tools : [];
  const fallbackParts = [
    metadata.authenticatedUserEmail || 'unknown-email',
    metadata.deviceId || 'unknown-device',
    metadata.sessionId || 'unknown-session',
    model || 'unknown-model',
    bodySha256Hex(Buffer.from(instructions)),
    bodySha256Hex(Buffer.from(stableJsonStringify(tools))),
  ];
  return `pool:${metadata.poolId}:home:${metadata.codexHome}:fallback:${fallbackParts.join(':')}`;
};

const resolveCodexHomeAffinityKey = (
  body: Buffer,
  metadata: { sessionId: string | null }
): string | null => {
  return accountAffinity(safeJsonParse(body), metadata.sessionId);
};

const startsWithJsonItems = (items: string[], prefix: string[]): boolean => {
  if (prefix.length > items.length) {
    return false;
  }
  for (let index = 0; index < prefix.length; index += 1) {
    if (items[index] !== prefix[index]) {
      return false;
    }
  }
  return true;
};

export const maybeRewriteResponsesContinuation = (
  body: Buffer,
  config: ServiceConfig,
  runtimeState: RuntimeState,
  metadata: ResponsesContinuationMetadata,
  options: { ignorePriorState?: boolean } = {}
): {
  body: Buffer;
  rewrite: ResponsesContinuationRewrite;
  capture: ResponsesContinuationCapture;
} => {
  const rewrite = defaultResponsesContinuationRewrite(
    Boolean(config.responsesStatefulRewriteEnabled)
  );
  if (!config.responsesStatefulRewriteEnabled) {
    return { body, rewrite, capture: null };
  }
  const parsed = safeJsonParse(body);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    rewrite.reason = 'body_not_json_object';
    return { body, rewrite, capture: null };
  }
  const record = parsed as Record<string, unknown>;
  if (!Array.isArray(record.input)) {
    rewrite.reason = 'input_not_array';
    return { body, rewrite, capture: null };
  }
  if (stringField(record.previous_response_id)) {
    rewrite.reason = 'already_has_previous_response_id';
    return { body, rewrite, capture: null };
  }
  const key = responseContinuationKey(record, metadata);
  rewrite.key = key;
  const originalInputItemJsons = record.input.map(item => stableJsonStringify(item));
  rewrite.originalInputItems = originalInputItemJsons.length;
  const nextRecord: Record<string, unknown> = { ...record };
  let changed = false;
  if (nextRecord.store !== true) {
    nextRecord.store = true;
    rewrite.storeForced = true;
    changed = true;
  }

  let state =
    !options.ignorePriorState && key ? runtimeState.responsesContinuations.get(key) : null;
  if (key && state && Date.now() - state.updatedAtMs > RESPONSES_CONTINUATION_TTL_MS) {
    runtimeState.responsesContinuations.delete(key);
    state = null;
  }
  if (!state) {
    rewrite.reason = options.ignorePriorState
      ? 'upstream_rejected_continuation_fallback'
      : 'priming_store_true_no_prior_response';
  } else {
    const expectedPrefix = [...state.inputItemJsons, ...state.outputItemJsons];
    if (!startsWithJsonItems(originalInputItemJsons, expectedPrefix)) {
      rewrite.reason = 'prior_response_prefix_mismatch';
    } else if (expectedPrefix.length === originalInputItemJsons.length) {
      rewrite.reason = 'no_new_input_after_prior_response';
    } else {
      const rewrittenInput = record.input.slice(expectedPrefix.length);
      nextRecord.input = rewrittenInput;
      nextRecord.previous_response_id = state.responseId;
      rewrite.applied = true;
      rewrite.reason = 'applied';
      rewrite.previousResponseIdPrefix = state.responseId.slice(0, 16);
      rewrite.rewrittenInputItems = rewrittenInput.length;
      changed = true;
    }
  }

  return {
    body: changed ? Buffer.from(JSON.stringify(nextRecord)) : body,
    rewrite,
    capture: key ? { key, originalInputItemJsons } : null,
  };
};

export const maybeAddResponsesContextManagement = (
  body: Buffer,
  config: ServiceConfig
): { body: Buffer; rewrite: ResponsesCompactionRewrite } => {
  const configuredThreshold = configuredPositiveNumber(config.codexResponsesCompactThresholdTokens);
  const thresholdTokens = configuredThreshold === null ? null : Math.floor(configuredThreshold);
  const rewrite: ResponsesCompactionRewrite = {
    enabled: thresholdTokens !== null,
    applied: false,
    thresholdTokens,
    reason: thresholdTokens === null ? 'disabled' : 'not_evaluated',
  };
  if (thresholdTokens === null) {
    return { body, rewrite };
  }
  const parsed = safeJsonParse(body);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    rewrite.reason = 'body_not_json_object';
    return { body, rewrite };
  }
  const record = parsed as Record<string, unknown>;
  if (Array.isArray(record.context_management)) {
    rewrite.reason = 'client_context_management_preserved';
    return { body, rewrite };
  }
  rewrite.applied = true;
  rewrite.reason = 'compaction_threshold_added';
  return {
    body: Buffer.from(
      JSON.stringify({
        ...record,
        context_management: [{ type: 'compaction', compact_threshold: thresholdTokens }],
      })
    ),
    rewrite,
  };
};

const rewriteResponsesContinuationForHome = (
  context: ResponsesContinuationContext,
  config: ServiceConfig,
  runtimeState: RuntimeState,
  codexHome: string,
  options: { ignorePriorState?: boolean } = {}
): Buffer => {
  const result = maybeRewriteResponsesContinuation(
    context.originalBody,
    config,
    runtimeState,
    { ...context.metadata, codexHome },
    options
  );
  context.rewrite = result.rewrite;
  context.capture = result.capture;
  return result.body;
};

const defaultServiceTierRewrite = (enabled: boolean): ServiceTierRewrite => ({
  enabled,
  applied: false,
  originalServiceTier: null,
  forwardedServiceTier: null,
  reason: enabled ? 'not_evaluated' : 'disabled',
});

export const maybeRewriteFastPriorityServiceTier = (
  body: Buffer,
  config: ServiceConfig
): { body: Buffer; rewrite: ServiceTierRewrite } => {
  const rewrite = defaultServiceTierRewrite(Boolean(config.codexDisableFastPriorityServiceTier));
  if (!config.codexDisableFastPriorityServiceTier) {
    return { body, rewrite };
  }
  const parsed = safeJsonParse(body);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    rewrite.reason = 'body_not_json_object';
    return { body, rewrite };
  }
  const record = parsed as Record<string, unknown>;
  const serviceTier = stringField(record.service_tier);
  rewrite.originalServiceTier = serviceTier;
  if (serviceTier !== 'priority' && serviceTier !== 'fast') {
    rewrite.forwardedServiceTier = serviceTier;
    rewrite.reason = serviceTier ? 'service_tier_allowed' : 'service_tier_missing';
    return { body, rewrite };
  }
  const nextRecord = { ...record };
  delete nextRecord.service_tier;
  rewrite.applied = true;
  rewrite.forwardedServiceTier = null;
  rewrite.reason = 'fast_priority_service_tier_removed';
  return { body: Buffer.from(stableJsonStringify(nextRecord), 'utf8'), rewrite };
};

const defaultReasoningEffortRewrite = (
  targetEffort: string | null | undefined
): ReasoningEffortRewrite => ({
  enabled: Boolean(targetEffort),
  applied: false,
  originalReasoningEffort: null,
  forwardedReasoningEffort: targetEffort || null,
  reason: targetEffort ? 'not_evaluated' : 'disabled',
});

export const maybeRewriteCodexReasoningEffort = (
  body: Buffer,
  config: ServiceConfig
): { body: Buffer; rewrite: ReasoningEffortRewrite } => {
  const forcedEffort = stringField(config.codexForceReasoningEffort);
  const targetEffort = forcedEffort ?? 'medium';
  const rewrite = defaultReasoningEffortRewrite(targetEffort);

  const parsed = safeJsonParse(body);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    rewrite.reason = 'body_not_json_object';
    return { body, rewrite };
  }

  const record = parsed as Record<string, unknown>;
  const reasoning =
    record.reasoning && typeof record.reasoning === 'object' && !Array.isArray(record.reasoning)
      ? (record.reasoning as Record<string, unknown>)
      : null;
  const originalReasoningEffort =
    stringField(record.reasoning_effort) ??
    stringField(record.model_reasoning_effort) ??
    stringField(reasoning?.effort);
  rewrite.originalReasoningEffort = originalReasoningEffort;
  if (!forcedEffort && originalReasoningEffort) {
    rewrite.forwardedReasoningEffort = originalReasoningEffort;
    rewrite.reason = 'requested_reasoning_effort_preserved';
    return { body, rewrite };
  }

  if (
    originalReasoningEffort === targetEffort &&
    reasoning &&
    stringField(reasoning.effort) === targetEffort
  ) {
    rewrite.reason = 'already_target_reasoning_effort';
    return { body, rewrite };
  }

  const nextRecord = { ...record };
  nextRecord.reasoning = { ...(reasoning ?? {}), effort: targetEffort };
  if (Object.prototype.hasOwnProperty.call(nextRecord, 'reasoning_effort')) {
    nextRecord.reasoning_effort = targetEffort;
  }
  if (Object.prototype.hasOwnProperty.call(nextRecord, 'model_reasoning_effort')) {
    nextRecord.model_reasoning_effort = targetEffort;
  }

  rewrite.applied = true;
  rewrite.forwardedReasoningEffort = targetEffort;
  rewrite.reason = originalReasoningEffort
    ? 'reasoning_effort_forced'
    : 'reasoning_effort_defaulted';
  return { body: Buffer.from(stableJsonStringify(nextRecord), 'utf8'), rewrite };
};

export const updateResponsesContinuationState = (
  runtimeState: RuntimeState,
  capture: ResponsesContinuationCapture,
  metrics: ResponseMetrics
): void => {
  if (!capture || !metrics.responseCompleted || !metrics.responseId || !metrics.outputItemJsons) {
    return;
  }
  runtimeState.responsesContinuations.delete(capture.key);
  while (runtimeState.responsesContinuations.size >= MAX_RESPONSES_CONTINUATIONS) {
    const oldestKey = runtimeState.responsesContinuations.keys().next().value as string | undefined;
    if (!oldestKey) break;
    runtimeState.responsesContinuations.delete(oldestKey);
  }
  runtimeState.responsesContinuations.set(capture.key, {
    responseId: metrics.responseId,
    inputItemJsons: capture.originalInputItemJsons,
    outputItemJsons: metrics.outputItemJsons,
    updatedAtMs: Date.now(),
  });
};

const extractUsageMetrics = (usage: unknown): ModelUsageMetrics | null => {
  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) {
    return null;
  }
  const record = usage as Record<string, unknown>;
  const inputDetails =
    record.input_tokens_details && typeof record.input_tokens_details === 'object'
      ? (record.input_tokens_details as Record<string, unknown>)
      : null;
  const outputDetails =
    record.output_tokens_details && typeof record.output_tokens_details === 'object'
      ? (record.output_tokens_details as Record<string, unknown>)
      : null;
  return {
    inputTokens: numberField(record.input_tokens) ?? numberField(record.prompt_tokens),
    outputTokens: numberField(record.output_tokens) ?? numberField(record.completion_tokens),
    totalTokens: numberField(record.total_tokens),
    cachedInputTokens:
      numberField(record.cached_input_tokens) ?? numberField(inputDetails?.cached_tokens),
    reasoningOutputTokens:
      numberField(record.reasoning_output_tokens) ?? numberField(outputDetails?.reasoning_tokens),
  };
};

const mergeUsageMetrics = (
  current: ModelUsageMetrics | null,
  next: ModelUsageMetrics | null
): ModelUsageMetrics | null => {
  if (!next) {
    return current;
  }
  if (!current) {
    return next;
  }
  return {
    inputTokens: next.inputTokens ?? current.inputTokens,
    outputTokens: next.outputTokens ?? current.outputTokens,
    totalTokens: next.totalTokens ?? current.totalTokens,
    cachedInputTokens: next.cachedInputTokens ?? current.cachedInputTokens,
    reasoningOutputTokens: next.reasoningOutputTokens ?? current.reasoningOutputTokens,
  };
};

const recordUsageFromPayload = (metrics: ResponseMetrics, payload: unknown): void => {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return;
  }
  const record = payload as Record<string, unknown>;
  metrics.usage = mergeUsageMetrics(metrics.usage, extractUsageMetrics(record.usage));
  const nestedResponse =
    record.response && typeof record.response === 'object'
      ? (record.response as Record<string, unknown>)
      : null;
  if (nestedResponse) {
    metrics.usage = mergeUsageMetrics(metrics.usage, extractUsageMetrics(nestedResponse.usage));
    metrics.responseId = stringField(nestedResponse.id) ?? metrics.responseId;
    if (Array.isArray(nestedResponse.output)) {
      metrics.outputItemJsons = nestedResponse.output.map(item => stableJsonStringify(item));
    }
  }
  metrics.responseId = stringField(record.id) ?? metrics.responseId;
  if (Array.isArray(record.output)) {
    metrics.outputItemJsons = record.output.map(item => stableJsonStringify(item));
  }
  const eventType = stringField(record.type);
  if (['response.completed', 'response.done', 'response.failed', 'response.incomplete'].includes(eventType ?? '')) {
    metrics.responseTerminal = true;
  }
  if (eventType === 'error' || eventType === 'response.failed' || nestedResponse?.status === 'failed') {
    const error = (nestedResponse?.error ?? record.error ?? record) as Record<string, unknown>;
    metrics.responseError = {
      code: stringField(error?.code)?.slice(0, 100) ?? null,
      message: (stringField(error?.message) ?? 'Upstream model response failed.').slice(0, 1_000),
    };
  }
  if (eventType === 'response.completed' || eventType === 'response.done') {
    metrics.responseCompleted = true;
  }
};

/** A short machine token such as invalid_request_error, or undefined. Never free text. */
const logSafeErrorToken = (value: unknown): string | undefined =>
  typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,60}$/.test(value) ? value : undefined;

/** The provider's error type or code from a JSON error body, without its message. */
const upstreamErrorType = (body: string): string | undefined => {
  try {
    const parsed = JSON.parse(body.trim().slice(0, 200_000)) as Record<string, any>;
    const error = parsed?.error && typeof parsed.error === 'object' ? parsed.error : parsed;
    return logSafeErrorToken(error?.type) ?? logSafeErrorToken(error?.code) ?? logSafeErrorToken(error?.status);
  } catch {
    return undefined;
  }
};

const parseSseBlock = (metrics: ResponseMetrics, block: string): void => {
  const dataLines = block
    .split(/\r?\n/)
    .filter(line => line.startsWith('data:'))
    .map(line => line.slice(5).trimStart());
  if (dataLines.length === 0) {
    return;
  }
  const data = dataLines.join('\n').trim();
  if (!data || data === '[DONE]') {
    return;
  }
  metrics.sseEventCount += 1;
  try {
    recordUsageFromPayload(metrics, JSON.parse(data));
  } catch {
    // Ignore non-JSON SSE payloads.
  }
};

const recordResponseChunk = (metrics: ResponseMetrics, chunk: Buffer): void => {
  const receivedAtMs = Date.now();
  if (metrics.firstResponseByteAtMs === null) {
    metrics.firstResponseByteAtMs = receivedAtMs;
  }
  if (metrics.lastResponseChunkAtMs !== null) {
    metrics.maxResponseChunkGapMs = Math.max(
      metrics.maxResponseChunkGapMs,
      receivedAtMs - metrics.lastResponseChunkAtMs
    );
  }
  metrics.lastResponseChunkAtMs = receivedAtMs;
  metrics.responseByteLength += chunk.byteLength;
  const text = chunk.toString('utf8');
  metrics.sseRemainder += text;
  let boundaryIndex = metrics.sseRemainder.search(/\r?\n\r?\n/);
  while (boundaryIndex >= 0) {
    const block = metrics.sseRemainder.slice(0, boundaryIndex);
    const match = metrics.sseRemainder.slice(boundaryIndex).match(/^\r?\n\r?\n/);
    metrics.sseRemainder = metrics.sseRemainder.slice(boundaryIndex + (match?.[0].length ?? 2));
    parseSseBlock(metrics, block);
    boundaryIndex = metrics.sseRemainder.search(/\r?\n\r?\n/);
  }
  if (metrics.textSample.length < 2_000_000) {
    metrics.textSample = `${metrics.textSample}${text}`.slice(0, 2_000_000);
  }
};

const finalizeResponseMetrics = (metrics: ResponseMetrics): void => {
  if (metrics.sseRemainder.trim()) {
    parseSseBlock(metrics, metrics.sseRemainder);
  }
  const trimmed = metrics.textSample.trim();
  if (trimmed.startsWith('{')) {
    try {
      recordUsageFromPayload(metrics, JSON.parse(trimmed));
    } catch {
      // Ignore non-JSON response bodies.
    }
  }
  metrics.sseRemainder = '';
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




const singleHeader = (headers: IncomingHttpHeaders, name: string): string | null => {
  const value = headers[name.toLowerCase()];
  if (Array.isArray(value)) {
    return value[0] ?? null;
  }
  return typeof value === 'string' && value.trim() ? value.trim() : null;
};


const codexClientVersionCache = new Map<string, string | null>();

const normalizeCodexCliVersion = (value: string): string | null => {
  const match = value
    .trim()
    .match(/(?:codex(?:-cli)?\s+)?([0-9]+(?:\.[0-9]+){2}(?:-[0-9A-Za-z.-]+)?)/);
  return match?.[1] ?? null;
};

const readCodexPackageVersionNearCli = (codexCliPath: string): string | null => {
  try {
    const resolvedCliPath = realpathSync(codexCliPath);
    const candidates = [
      join(dirname(dirname(resolvedCliPath)), 'package.json'),
      join(dirname(resolvedCliPath), 'package.json'),
    ];
    for (const candidate of candidates) {
      try {
        const parsed = JSON.parse(readFileSync(candidate, 'utf8')) as { version?: unknown };
        if (typeof parsed.version === 'string') {
          const normalized = normalizeCodexCliVersion(parsed.version);
          if (normalized) {
            return normalized;
          }
        }
      } catch {
        // Keep trying nearby package locations.
      }
    }
  } catch {
    return null;
  }
  return null;
};

const resolveCodexClientVersion = (config: ServiceConfig): string | null => {
  const configured = config.codexClientVersion?.trim();
  if (configured) {
    return configured;
  }

  const codexCliPath = (config.codexCliPath || 'codex').trim();
  const cached = codexClientVersionCache.get(codexCliPath);
  if (cached !== undefined) {
    return cached;
  }

  const packageVersion = readCodexPackageVersionNearCli(codexCliPath);
  if (packageVersion) {
    codexClientVersionCache.set(codexCliPath, packageVersion);
    return packageVersion;
  }

  try {
    const result = spawnSync(codexCliPath, ['--version'], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const cliVersion = normalizeCodexCliVersion(`${result.stdout || ''}\n${result.stderr || ''}`);
    codexClientVersionCache.set(codexCliPath, cliVersion);
    return cliVersion;
  } catch {
    codexClientVersionCache.set(codexCliPath, null);
    return null;
  }
};

const resolveConfiguredCodexHomes = (config: ServiceConfig): string[] => {
  const configured = (config.codexHomes || []).map(home => home.trim()).filter(Boolean);
  const existingHomes = configured.filter(home => existsSync(home));
  if (existingHomes.length !== configured.length) {
    for (const home of configured) {
      if (!existsSync(home)) {
        console.warn('[ModelProxy] Skipping configured Codex home that does not exist', {
          codexHome: home,
        });
      }
    }
  }
  if (existingHomes.length > 0) {
    return Array.from(new Set(existingHomes));
  }
  if (config.localAccountScoped) return [];
  const fallback = (config.codexHome || `${process.env.HOME}/.codex`).trim();
  return fallback && existsSync(fallback) ? [fallback] : [];
};

const resolveGrokHomePath = (home: string): string | null => {
  try {
    return realpathSync(home);
  } catch {
    return null;
  }
};

const resolveReservedGrokHomes = (config: ServiceConfig): Set<string> => {
  const homes = new Set<string>();
  for (const members of Object.values(config.teamGrokHomes ?? {})) {
    if (!Array.isArray(members)) continue;
    for (const member of members) {
      if (typeof member?.home !== 'string' || !member.home.trim()) continue;
      const resolved = resolveGrokHomePath(member.home.trim());
      if (resolved) homes.add(resolved);
    }
  }
  return homes;
};

const resolveTeamGrokHomes = (config: ServiceConfig, poolId: string): Map<string, string> => {
  const homes = new Map<string, string>();
  if (!config.teamGrokHomes || !Object.hasOwn(config.teamGrokHomes, poolId)) return homes;
  const members = config.teamGrokHomes[poolId];
  if (!Array.isArray(members)) return homes;
  for (const member of members) {
    if (typeof member?.home !== 'string' || !member.home.trim() ||
        typeof member.accountId !== 'string' || !/^[a-f0-9]{64}$/.test(member.accountId)) continue;
    const resolved = protectedLocalHome(member.home.trim(), config);
    if (resolved && resolveGrokHomePath(join(resolved, 'auth.json')) === join(resolved, 'auth.json')) {
      if (homes.has(resolved) && homes.get(resolved) !== member.accountId) return new Map();
      homes.set(resolved, member.accountId);
    }
  }
  return homes;
};

export const resolveConfiguredGrokHomes = (config: ServiceConfig): string[] => {
  const reserved = resolveReservedGrokHomes(config);
  const configured = [...(config.grokHomes || []), ...Object.values(config.grokAccountHomes || {})]
    .map(home => home.trim())
    .filter(Boolean);
  const existingHomes = configured.filter(home => existsSync(home) && !reserved.has(resolveGrokHomePath(home) ?? ''));
  if (existingHomes.length !== configured.length) {
    for (const home of configured) {
      if (!existsSync(home)) {
        console.warn('[ModelProxy] Skipping configured Grok home that does not exist', {
          grokHome: home,
        });
      }
    }
  }
  if (existingHomes.length > 0) {
    return Array.from(new Set(existingHomes));
  }
  if (config.localAccountScoped) return [];
  const fallback = (config.grokHome || `${process.env.HOME}/.grok`).trim();
  if (reserved.has(resolveGrokHomePath(fallback) ?? '')) return [];
  if (fallback && existsSync(join(fallback, 'auth.json'))) {
    return [fallback];
  }
  if (config.grokApiKey?.trim()) {
    return fallback ? [fallback] : [];
  }
  return fallback && existsSync(fallback) ? [fallback] : [];
};

type GrokAuthRecord = {
  key?: unknown;
  refresh_token?: unknown;
  expires_at?: unknown;
  email?: unknown;
  oidc_client_id?: unknown;
};

const grokAuthRecordFromUnknown = (value: unknown): GrokAuthRecord | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const tokens =
    record.tokens && typeof record.tokens === 'object' && !Array.isArray(record.tokens)
      ? (record.tokens as Record<string, unknown>)
      : record;
  return {
    key: tokens.key ?? tokens.access_token ?? record.key ?? record.access_token,
    refresh_token: tokens.refresh_token ?? record.refresh_token,
    expires_at: tokens.expires_at ?? record.expires_at,
    email: record.email,
    oidc_client_id: record.oidc_client_id ?? record.client_id,
  };
};

const readGrokAuthJson = (grokHome: string): Record<string, unknown> | null => {
  try {
    const raw = readFileSync(join(grokHome, 'auth.json'), 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
};

const isXaiApiIssuer = (issuer: string): boolean =>
  /auth\.x\.ai|accounts\.x\.ai|api\.x\.ai/i.test(issuer);

const isGrokComIssuer = (issuer: string): boolean => /grok\.com/i.test(issuer);

const isXaiApiKey = (key: string): boolean => key.startsWith('xai-') || key.startsWith('xai_');

export const listGrokAuthEntries = (
  parsed: Record<string, unknown>
): Array<{ issuer: string; record: GrokAuthRecord }> => {
  const entries: Array<{ issuer: string; record: GrokAuthRecord }> = [];
  for (const [issuer, value] of Object.entries(parsed)) {
    if (
      !issuer.startsWith('http://') &&
      !issuer.startsWith('https://') &&
      !/x\.ai|grok/i.test(issuer)
    ) {
      continue;
    }
    const record = grokAuthRecordFromUnknown(value);
    if (record) {
      entries.push({ issuer, record });
    }
  }
  if (entries.length === 0) {
    const topLevel = grokAuthRecordFromUnknown(parsed);
    const key = typeof topLevel?.key === 'string' ? topLevel.key.trim() : '';
    const refresh =
      typeof topLevel?.refresh_token === 'string' ? topLevel.refresh_token.trim() : '';
    if (topLevel && (key || refresh)) {
      entries.push({ issuer: 'https://auth.x.ai', record: topLevel });
    }
  }
  return entries;
};

export const selectPreferredGrokAuthEntry = (
  entries: Array<{ issuer: string; record: GrokAuthRecord }>
): { issuer: string; record: GrokAuthRecord } | null => {
  if (entries.length === 0) {
    return null;
  }
  const score = (entry: { issuer: string; record: GrokAuthRecord }): number => {
    const issuer = entry.issuer;
    const key = typeof entry.record.key === 'string' ? entry.record.key.trim() : '';
    const refresh =
      typeof entry.record.refresh_token === 'string' ? entry.record.refresh_token.trim() : '';
    let value = 0;
    if (isXaiApiIssuer(issuer) && key) value += 400;
    if (isXaiApiKey(key)) value += 300;
    if (isXaiApiIssuer(issuer) && refresh) value += 200;
    if (key && !isGrokComIssuer(issuer)) value += 100;
    if (key) value += 50;
    if (refresh && !isGrokComIssuer(issuer)) value += 20;
    if (isGrokComIssuer(issuer)) value -= 250;
    return value;
  };
  return [...entries].sort((left, right) => score(right) - score(left))[0] ?? null;
};

const resolveGrokAuthEntry = (
  grokHome: string
): { issuer: string; record: GrokAuthRecord } | null => {
  const parsed = readGrokAuthJson(grokHome);
  if (!parsed) {
    return null;
  }
  return selectPreferredGrokAuthEntry(listGrokAuthEntries(parsed));
};

const resolveGrokAccessToken = (config: ServiceConfig, grokHome: string): string | null => {
  const envKey = config.grokApiKey?.trim();
  if (envKey) {
    return envKey;
  }
  const entry = resolveGrokAuthEntry(grokHome);
  const key = typeof entry?.record.key === 'string' ? entry.record.key.trim() : '';
  return key || null;
};

const resolveGrokAccessTokenAccountId = (token: string | null): string | null => {
  const payload = token ? decodeJwtPayload(token) : null;
  if (typeof payload?.iss !== 'string' || !payload.iss || typeof payload.sub !== 'string' || !payload.sub) {
    return null;
  }
  return createHash('sha256').update(JSON.stringify([payload.iss, payload.sub])).digest('hex');
};

const resolveGrokAccountId = (config: ServiceConfig, grokHome: string): string => {
  const entry = resolveGrokAuthEntry(grokHome);
  const email = typeof entry?.record.email === 'string' ? entry.record.email.trim() : '';
  return normalizeAccountId(email) || `grok:${grokHome}`;
};

const grokAccessTokenExpiresSoon = (token: string | null, grokHome: string): boolean => {
  if (!token) {
    return true;
  }
  if (isXaiApiKey(token)) {
    return false;
  }
  const payload = decodeJwtPayload(token);
  const exp = typeof payload?.exp === 'number' ? payload.exp * 1000 : null;
  if (exp && Number.isFinite(exp)) {
    return exp - Date.now() < 60_000;
  }
  const entry = resolveGrokAuthEntry(grokHome);
  if (typeof entry?.record.expires_at === 'string') {
    const parsed = Date.parse(entry.record.expires_at);
    if (Number.isFinite(parsed)) {
      return parsed - Date.now() < 60_000;
    }
  }
  return false;
};

const persistGrokAccessToken = (
  grokHome: string,
  accessToken: string,
  refreshToken?: string | null,
  expiresAt?: string | null
): void => {
  const parsed = readGrokAuthJson(grokHome) || {};
  const entry = resolveGrokAuthEntry(grokHome);
  const issuer = entry?.issuer || 'https://auth.x.ai';
  const current =
    parsed[issuer] && typeof parsed[issuer] === 'object' && !Array.isArray(parsed[issuer])
      ? (parsed[issuer] as Record<string, unknown>)
      : {};
  parsed[issuer] = {
    ...current,
    key: accessToken,
    ...(refreshToken ? { refresh_token: refreshToken } : {}),
    ...(expiresAt ? { expires_at: expiresAt } : {}),
  };
  mkdirSync(grokHome, { recursive: true, mode: 0o700 });
  writeFileSync(join(grokHome, 'auth.json'), JSON.stringify(parsed, null, 2), {
    encoding: 'utf8',
    mode: 0o600,
  });
};

const refreshGrokAuthToken = async (config: ServiceConfig, grokHome: string): Promise<boolean> => {
  const entry = resolveGrokAuthEntry(grokHome);
  const refreshToken =
    typeof entry?.record.refresh_token === 'string' ? entry.record.refresh_token.trim() : '';
  if (!refreshToken) {
    return false;
  }
  const tokenUrl = config.grokOAuthTokenUrl?.trim() || DEFAULT_GROK_OAUTH_TOKEN_URL;
  const clientId =
    (typeof entry?.record.oidc_client_id === 'string' && entry.record.oidc_client_id.trim()) ||
    config.grokOAuthClientId?.trim() ||
    DEFAULT_GROK_OAUTH_CLIENT_ID;
  try {
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: clientId,
    });
    const response = await fetch(tokenUrl, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    });
    const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (!response.ok) {
      console.warn('[ModelProxy] Grok OAuth refresh failed', {
        grokHome,
        status: response.status,
      });
      return false;
    }
    const accessToken =
      typeof payload?.access_token === 'string' ? payload.access_token.trim() : '';
    if (!accessToken) {
      return false;
    }
    const nextRefresh =
      typeof payload?.refresh_token === 'string' ? payload.refresh_token.trim() : refreshToken;
    const expiresIn = typeof payload?.expires_in === 'number' ? payload.expires_in : null;
    const expiresAt =
      expiresIn && Number.isFinite(expiresIn)
        ? new Date(Date.now() + expiresIn * 1000).toISOString()
        : null;
    persistGrokAccessToken(grokHome, accessToken, nextRefresh, expiresAt);
    return true;
  } catch (error) {
    console.warn('[ModelProxy] Grok OAuth refresh error', {
      grokHome,
      message: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
};

const resolveGrokApiBaseUrl = (config: ServiceConfig): string =>
  (config.grokApiBaseUrl?.trim() || DEFAULT_GROK_API_BASE_URL).replace(/\/+$/, '');

const handleGrokBackendProxyRequest = async (
  req: IncomingMessage,
  res: ServerResponse,
  body: Buffer,
  config: ServiceConfig,
  runtimeState: RuntimeState,
  responseMetrics: ResponseMetrics,
  attemptMetrics: UpstreamAttemptMetrics,
  options: { writeFailure?: boolean; affinityKey?: string | null; teamPool?: { id: string; homes: Map<string, string> } } = {}
): Promise<boolean> => {
  const writeFailure = options.writeFailure !== false;
  const teamPool = options.teamPool;
  const grokHomes = teamPool ? Array.from(teamPool.homes.keys()) : resolveConfiguredGrokHomes(config);
  const fallbackHome = config.grokHome || `${process.env.HOME}/.grok`;
  const allowGlobalKey = !teamPool && Boolean(config.grokApiKey?.trim()) &&
    !resolveReservedGrokHomes(config).has(resolveGrokHomePath(fallbackHome) ?? '');
  const authConfig = teamPool ? { ...config, grokApiKey: null } : config;
  const getAccessToken = (home: string): string | null => {
    const token = resolveGrokAccessToken(authConfig, home);
    if (teamPool && resolveGrokAccessTokenAccountId(token) !== teamPool.homes.get(home)) return null;
    return token;
  };
  // xAI's OAuth Responses route reliably consumes user turns as message items.
  // The gateway signature above covers the original bytes, including string shorthand.
  let providerBody = body;
  if (teamPool) {
    const request = JSON.parse(body.toString('utf8'));
    if (typeof request.input === 'string') {
      providerBody = Buffer.from(JSON.stringify({ ...request, input: [
        { role: 'user', content: [{ type: 'input_text', text: request.input }] },
      ] }));
    }
  }
  const grokApiBaseUrl = resolveGrokApiBaseUrl(config);
  attemptMetrics.codexHomePoolSize = grokHomes.length;
  if (grokHomes.length === 0 && !allowGlobalKey) {
    if (!writeFailure) {
      return false;
    }
    json(res, 502, {
      error: 'Bad Gateway',
      message: 'Grok auth token is unavailable for the model proxy.',
    });
    return true;
  }
  const homes = grokHomes.length > 0 ? grokHomes : [fallbackHome];
  const grokPoolId = teamPool ? `team-grok:${teamPool.id}` : 'grok';
  const grokAffinityKey =
    options.affinityKey ??
    resolveCodexHomeAffinityKey(body, {
      sessionId: singleHeader(req.headers, 'x-aglit-session-id'),
    });
  const startIndex = selectCodexHomeIndexForRequest(
    runtimeState,
    grokPoolId,
    homes,
    grokAffinityKey,
    teamPool?.homes
  );
  let lastError = 'Grok auth token is unavailable for the model proxy.';

  for (let attempts = 0; attempts < homes.length; attempts += 1) {
    const activeHome = homes[(startIndex + attempts) % homes.length];
    attemptMetrics.codexHomeAttempts += 1;
    if (!teamPool) attemptMetrics.codexHome = activeHome;
    attemptMetrics.upstreamAttempts += 1;
    const now = Date.now();
    const homeFailure = activeCodexHomeFailure(runtimeState, homes, activeHome, now, true);
    if (homeFailure) {
      lastError = `Grok home ${activeHome} is temporarily unavailable.`;
      continue;
    }
    let accessToken = getAccessToken(activeHome);
    if (teamPool && !accessToken) continue;
    if (grokAccessTokenExpiresSoon(accessToken, activeHome)) {
      const refreshed = await refreshGrokAuthToken(authConfig, activeHome);
      accessToken = getAccessToken(activeHome);
      const jwtExp = accessToken ? decodeJwtPayload(accessToken)?.exp : null;
      const jwtExpired =
        typeof jwtExp === 'number' && Number.isFinite(jwtExp)
          ? jwtExp * 1000 - Date.now() < 60_000
          : false;
      if (!accessToken || (!refreshed && jwtExpired)) {
        markCodexHomeFailure(config, runtimeState, activeHome, 'auth_unusable');
        lastError = `Grok auth token is unavailable for home ${activeHome}.`;
        continue;
      }
    }
    if (!accessToken) {
      lastError = `Grok auth token is unavailable for home ${activeHome}.`;
      continue;
    }

    const requestUrl = new URL(req.url || '/', 'http://model-proxy.local');
    const upstreamUrl = resolveGrokUpstreamUrl(
      requestUrl.pathname,
      requestUrl.search,
      grokApiBaseUrl
    );
    const headers = teamPool
      ? new Headers({ 'Content-Type': 'application/json', Accept: singleHeader(req.headers, 'accept') || '*/*' })
      : stripHopByHopHeaders(req.headers);
    headers.set('Authorization', `Bearer ${accessToken}`);
    headers.delete('chatgpt-account-id');
    headers.delete('ChatGPT-Account-Id');
    let upstream: globalThis.Response;
    try {
      upstream = await fetch(upstreamUrl, {
        method: req.method,
        headers,
        body: req.method === 'GET' || req.method === 'HEAD' ? undefined : new Uint8Array(providerBody),
      });
    } catch (error) {
      lastError = error instanceof Error ? error.message : 'Grok upstream request failed.';
      continue;
    }
    if (upstream.status === 401 || upstream.status === 403) {
      const refreshed = (!teamPool || getAccessToken(activeHome)) && await refreshGrokAuthToken(authConfig, activeHome);
      if (refreshed) {
        attemptMetrics.retriedAfter401 = true;
        const retryToken = getAccessToken(activeHome);
        if (retryToken) {
          try {
            upstream = await fetch(upstreamUrl, {
              method: req.method,
              headers: {
                ...Object.fromEntries(headers.entries()),
                Authorization: `Bearer ${retryToken}`,
              },
              body: req.method === 'GET' || req.method === 'HEAD' ? undefined : new Uint8Array(providerBody),
            });
          } catch (error) {
            lastError = error instanceof Error ? error.message : 'Grok upstream retry failed.';
            continue;
          }
        }
      }
    }
    if (upstream.status === 429) {
      markCodexHomeFailure(config, runtimeState, activeHome, 'quota_exhausted', {
        status: upstream.status,
      });
      lastError = `Grok quota exhausted for home ${activeHome}.`;
      if (attempts < homes.length - 1) {
        const nextIndex = (startIndex + attempts + 1) % homes.length;
        if (!grokAffinityKey?.startsWith('prompt:aglit-chat-v1-')) stickHomeAssignment(runtimeState, grokPoolId, grokAffinityKey, nextIndex, homes);
        await upstream.arrayBuffer().catch(() => undefined);
        continue;
      }
    }
    if (shouldRotateGrokHomeOnUpstreamStatus(upstream.status) && attempts < homes.length - 1) {
      lastError = `Grok upstream HTTP ${upstream.status} from home ${activeHome}.`;
      if (!teamPool) {
        console.warn('[ModelProxy] Rotating Grok home after upstream failure', {
          grokHome: activeHome,
          status: upstream.status,
          remainingHomes: homes.length - attempts - 1,
        });
      }
      if (upstream.status === 401 || upstream.status === 403) {
        markCodexHomeFailure(config, runtimeState, activeHome, 'auth_unusable', {
          status: upstream.status,
        });
      } else if (upstream.status === 429) {
        markCodexHomeFailure(config, runtimeState, activeHome, 'quota_exhausted', {
          status: upstream.status,
        });
      }
      const nextIndex = (startIndex + attempts + 1) % homes.length;
      if (!grokAffinityKey?.startsWith('prompt:aglit-chat-v1-')) stickHomeAssignment(runtimeState, grokPoolId, grokAffinityKey, nextIndex, homes);
      await upstream.arrayBuffer().catch(() => undefined);
      continue;
    }
    if (upstream.status < 400) {
      clearCodexHomeFailure(runtimeState, activeHome);
      const successIndex = homes.indexOf(activeHome);
      stickHomeAssignment(
        runtimeState,
        grokPoolId,
        grokAffinityKey,
        successIndex >= 0 ? successIndex : startIndex, homes
      );
      stickProviderAssignment(runtimeState, grokAffinityKey, 'grok');
      const routedModel = teamPool ? summarizeModelRequestBody(body).model : GROK_FALLBACK_MODEL;
      attemptMetrics.routedModel = routedModel;
      if (!teamPool) attemptMetrics.fallbackProvider = 'grok';
      if (routedModel) res.setHeader('x-aglit-model-route', routedModel);
      res.setHeader('x-aglit-routed-provider', 'grok');
      await pipeUpstreamResponse(req, res, upstream, responseMetrics, {
        rewriteFunctionCallsToCustomTools: !writeFailure,
      });
      return true;
    }
    if (!writeFailure && shouldRotateGrokHomeOnUpstreamStatus(upstream.status)) {
      lastError = `Grok upstream HTTP ${upstream.status} from home ${activeHome}.`;
      await upstream.arrayBuffer().catch(() => undefined);
      continue;
    }
    if (upstream.status >= 400 && !writeFailure && attempts >= homes.length - 1) {
      lastError = `Grok upstream HTTP ${upstream.status} from home ${activeHome}.`;
      await upstream.arrayBuffer().catch(() => undefined);
      break;
    }
    await pipeUpstreamResponse(req, res, upstream, responseMetrics);
    return true;
  }

  if (!writeFailure) {
    return false;
  }
  json(res, 502, {
    error: 'Bad Gateway',
    message: teamPool ? 'The granted Grok account is unavailable.' : lastError,
  });
  return true;
};

const isGlmFallbackConfigured = (config: ServiceConfig): boolean =>
  Boolean(config.glmFallbackBaseUrl && config.glmFallbackApiKey?.trim());

const currentGlmFallbackSpentUsd = (config: ServiceConfig): number =>
  readGlmFallbackSpendUsd(config.glmFallbackSpendPath);

const isCodexProtocolFailure = (status: number, errorBody: string, statusText = ''): boolean => {
  if (status === 422) {
    return true;
  }
  if (status !== 400 && status !== 404) {
    return false;
  }
  const haystack = `${errorBody}\n${statusText}`.toLowerCase();
  return (
    haystack.includes('failed to deserialize') ||
    haystack.includes('unknown item type') ||
    haystack.includes('unprocessable')
  );
};

const resolveCodexHomeAuthState = (config: ServiceConfig, codexHome: string) => {
  const auth = readCodexAuthJson(config, codexHome);
  const accessToken =
    typeof auth?.tokens?.access_token === 'string' ? auth.tokens.access_token.trim() : '';
  const refreshToken =
    typeof auth?.tokens?.refresh_token === 'string' ? auth.tokens.refresh_token.trim() : '';
  let accessTokenExpiresAtMs: number | null = null;
  if (accessToken) {
    const exp = decodeJwtPayload(accessToken)?.exp;
    if (typeof exp === 'number' && Number.isFinite(exp)) {
      accessTokenExpiresAtMs = exp * 1000;
    }
  }
  if (accessTokenExpiresAtMs === null && typeof auth?.tokens?.expires_at === 'string') {
    const parsed = Date.parse(auth.tokens.expires_at);
    if (Number.isFinite(parsed)) {
      accessTokenExpiresAtMs = parsed;
    }
  }
  return { accessToken, refreshToken, accessTokenExpiresAtMs };
};

const shouldReplaceCodexHomeForAccountId = (
  config: ServiceConfig,
  existingHome: string,
  candidateHome: string
): boolean => {
  const existing = resolveCodexHomeAuthState(config, existingHome);
  const candidate = resolveCodexHomeAuthState(config, candidateHome);
  if (!candidate.accessToken) return false;
  if (!existing.accessToken) return true;

  const existingHasRefresh = existing.refreshToken.length > 0;
  const candidateHasRefresh = candidate.refreshToken.length > 0;
  if (candidateHasRefresh !== existingHasRefresh) {
    return candidateHasRefresh;
  }
  if (existing.accessTokenExpiresAtMs === null && candidate.accessTokenExpiresAtMs === null) {
    return false;
  }
  if (candidate.accessTokenExpiresAtMs === null) return false;
  if (existing.accessTokenExpiresAtMs === null) return true;
  return candidate.accessTokenExpiresAtMs > existing.accessTokenExpiresAtMs;
};

const normalizePoolId = (value: string | null | undefined): string =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim().toLowerCase() : 'default';

const normalizeAccountId = (value: string | null | undefined): string =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim().toLowerCase() : '';

const protectedLocalHome = (home: string, config: ServiceConfig): string | null => {
  try {
    const resolved = realpathSync(home);
    const directory = statSync(resolved);
    const credential = statSync(join(resolved, 'auth.json'));
    if (!directory.isDirectory() || !credential.isFile()) return null;
    if (process.platform === 'win32') {
      if (typeof config.verifyProtectedLocalAccountHome !== 'function') return null;
      const native = config.verifyProtectedLocalAccountHome(home);
      return typeof native === 'string' && native.toLowerCase() === resolved.toLowerCase() ? resolved : null;
    }
    const owner = process.getuid?.();
    if (
      owner === undefined ||
      directory.uid !== owner ||
      credential.uid !== owner ||
      (directory.mode & 0o077) !== 0 ||
      (credential.mode & 0o077) !== 0
    )
      return null;
    return resolved;
  } catch {
    return null;
  }
};

const resolveLocalAccountConfig = (
  config: ServiceConfig,
  ownerId: string,
  poolId: string
): ServiceConfig | null => {
  if (poolId !== `local:${ownerId}` || !config.localAccountOwners) return null;
  const owner = config.localAccountOwners[ownerId];
  if (!owner || !owner.codex || !owner.grok) return null;
  const usedByOtherOwner = new Set(
    Object.entries(config.localAccountOwners)
      .filter(([otherId]) => otherId !== ownerId)
      .flatMap(([, accounts]) => [
        ...Object.values(accounts.codex || {}),
        ...Object.values(accounts.grok || {}),
      ])
      .map(home => (typeof home === 'string' ? protectedLocalHome(home, config) : null))
      .filter((home): home is string => Boolean(home))
  );
  const homes = (accounts: Record<string, string>): Record<string, string> | null => {
    const resolved: Record<string, string> = {};
    for (const [accountId, home] of Object.entries(accounts)) {
      if (!normalizeAccountId(accountId) || typeof home !== 'string') return null;
      const protectedHome = protectedLocalHome(home, config);
      if (!protectedHome || usedByOtherOwner.has(protectedHome)) return null;
      resolved[normalizeAccountId(accountId)] = protectedHome;
    }
    return resolved;
  };
  const codex = homes(owner.codex);
  const grok = homes(owner.grok);
  if (!codex || !grok) return null;
  return {
    ...config,
    localAccountScoped: true,
    backend: 'codex',
    codexHome: '',
    codexHomes: Object.values(codex),
    codexAccountHomes: codex,
    codexAccountPools: { default: Object.keys(codex) },
    grokHome: '',
    grokHomes: Object.values(grok),
    grokAccountHomes: grok,
    grokApiKey: null,
    upstreamBaseUrl: null,
    upstreamAuthorization: null,
    glmFallbackBaseUrl: null,
    glmFallbackApiKey: null,
  };
};

const resolveCodexHomeAccountId = (config: ServiceConfig, codexHome: string): string => {
  const auth = readCodexAuthJson(config, codexHome);
  const accessToken =
    typeof auth?.tokens?.access_token === 'string' ? auth.tokens.access_token.trim() : null;
  const payload = decodeJwtPayload(accessToken || '');
  const directProfileEmail = stringField(payload?.['https://api.openai.com/profile.email']);
  const profile = payload?.['https://api.openai.com/profile'];
  const email =
    directProfileEmail ||
    (profile && typeof profile === 'object' && !Array.isArray(profile)
      ? stringField((profile as Record<string, unknown>).email)
      : null);
  return normalizeAccountId(email) || normalizeAccountId(codexHome) || codexHome;
};

const resolveConfiguredCodexAccountHomes = (config: ServiceConfig): Record<string, string> => {
  const configured = config.codexAccountHomes || {};
  const configuredHomes = resolveConfiguredCodexHomes(config);
  const accountHomes: Record<string, string> = {};
  for (const [accountId, home] of Object.entries(configured)) {
    const normalizedAccountId = normalizeAccountId(accountId);
    const normalizedHome = typeof home === 'string' ? home.trim() : '';
    if (normalizedAccountId && normalizedHome) {
      accountHomes[normalizedAccountId] = normalizedHome;
    }
  }

  for (const home of configuredHomes) {
    const accountId = resolveCodexHomeAccountId(config, home);
    if (!accountId) {
      continue;
    }
    const existingHome = accountHomes[accountId];
    if (
      existingHome &&
      existingHome !== home &&
      !shouldReplaceCodexHomeForAccountId(config, existingHome, home)
    ) {
      continue;
    }
    accountHomes[accountId] = home;
  }
  return accountHomes;
};

const resolveCodexPool = (
  config: ServiceConfig,
  requestedPoolId: string | null | undefined
): CodexPoolResolution => {
  const normalizedRequestedPoolId = normalizePoolId(requestedPoolId);
  const accountHomes = resolveConfiguredCodexAccountHomes(config);
  const defaultAccountIds = resolveConfiguredCodexHomes(config)
    .map(home => resolveCodexHomeAccountId(config, home))
    .map(normalizeAccountId)
    .filter(Boolean);
  const pools = new Map<string, string[]>([['default', defaultAccountIds]]);
  for (const [poolId, accountIds] of Object.entries(config.codexAccountPools || {})) {
    const normalizedAccountIds = Array.isArray(accountIds)
      ? accountIds.map(normalizeAccountId).filter(Boolean)
      : [];
    pools.set(normalizePoolId(poolId), Array.from(new Set(normalizedAccountIds)));
  }
  const accountIds = pools.get(normalizedRequestedPoolId) ?? [];
  const homes = accountIds
    .filter(accountId => Object.hasOwn(accountHomes, accountId))
    .map(accountId => accountHomes[accountId])
    .filter((home): home is string => Boolean(home));
  return {
    requestedPoolId: requestedPoolId || null,
    poolId: normalizedRequestedPoolId,
    fallbackApplied: false,
    accountIds,
    homes,
  };
};

const poolKey = (poolId: string): string => normalizePoolId(poolId);

const normalizeActiveCodexHomeIndex = (state: RuntimeState, homeCount: number): number => {
  if (homeCount <= 0) {
    state.activeCodexHomeIndex = 0;
    return 0;
  }
  const normalized = ((state.activeCodexHomeIndex % homeCount) + homeCount) % homeCount;
  state.activeCodexHomeIndex = normalized;
  return normalized;
};

const normalizeActiveCodexHomeIndexForPool = (
  state: RuntimeState,
  poolId: string,
  homeCount: number
): number => {
  if (poolId === 'default') {
    return normalizeActiveCodexHomeIndex(state, homeCount);
  }
  if (homeCount <= 0) {
    state.activeCodexHomeIndexesByPool.set(poolKey(poolId), 0);
    return 0;
  }
  const key = poolKey(poolId);
  const current = state.activeCodexHomeIndexesByPool.get(key) ?? 0;
  const normalized = ((current % homeCount) + homeCount) % homeCount;
  state.activeCodexHomeIndexesByPool.set(key, normalized);
  return normalized;
};

const setActiveCodexHomeIndexForPool = (
  state: RuntimeState,
  poolId: string,
  index: number
): void => {
  if (poolId === 'default') {
    state.activeCodexHomeIndex = index;
    return;
  }
  state.activeCodexHomeIndexesByPool.set(poolKey(poolId), index);
};

const selectNextCodexHomeIndexForPool = (
  state: RuntimeState,
  poolId: string,
  homeCount: number
): number => {
  if (homeCount <= 0) return 0;
  const key = poolKey(poolId);
  const current = state.nextCodexHomeIndexesByPool.get(key);
  const selected =
    current === undefined
      ? normalizeActiveCodexHomeIndexForPool(state, poolId, homeCount)
      : ((current % homeCount) + homeCount) % homeCount;
  state.nextCodexHomeIndexesByPool.set(key, (selected + 1) % homeCount);
  return selected;
};

const poolLoads = new WeakMap<RuntimeState, Map<string, ReturnType<typeof createPoolLoad>>>();
function codexLoad(state: RuntimeState, poolId: string) {
  let pools = poolLoads.get(state);
  if (!pools) poolLoads.set(state, pools = new Map());
  let load = pools.get(poolId);
  if (!load) {
    if (pools.size >= 256) pools.delete(pools.keys().next().value!);
    pools.set(poolId, load = createPoolLoad());
  }
  return load;
}

const stickyHomeKey = (poolId: string, affinityKey: string): string => `${poolId}\n${affinityKey}`;

const stickHomeAssignment = (
  state: RuntimeState,
  poolId: string,
  affinityKey: string | null,
  index: number,
  homes: string[]
): void => {
  if (!affinityKey || index < 0 || index >= homes.length) {
    return;
  }
  state.stickyHomesByAffinity.set(stickyHomeKey(poolId, affinityKey), { poolId, home: homes[index] });
};

const stickProviderAssignment = (
  state: RuntimeState,
  affinityKey: string | null,
  provider: StickyProviderAssignment
): void => {
  if (!affinityKey) {
    return;
  }
  state.stickyProviderByAffinity.set(affinityKey, provider);
};

const selectCodexHomeIndexForRequest = (
  state: RuntimeState,
  poolId: string,
  homes: string[],
  affinityKey: string | null,
  identities?: ReadonlyMap<string, string>
): number => {
  if (homes.length === 0) {
    return 0;
  }
  const now = Date.now();
  const isAvailable = (index: number): boolean =>
    (state.codexHomeFailures.get(homes[index])?.retryAfterMs ?? 0) <= now;
  if (!affinityKey) {
    return selectNextCodexHomeIndexForPool(state, poolId, homes.length);
  }
  const sticky = state.stickyHomesByAffinity.get(stickyHomeKey(poolId, affinityKey));
  if (sticky && sticky.poolId === poolId) {
    const index = homes.indexOf(sticky.home);
    if (index >= 0 && isAvailable(index)) return index;
  }
  const digest = createHash('sha256').update(`${poolId}\n${affinityKey}`).digest();
  const hash = digest.readUInt32BE(0);
  const load = identities ? undefined : codexLoad(state, poolId);
  const selected = selectAccountIndex({ count: homes.length, hash, available: isAvailable,
    load: load?.rank(affinityKey, now),
    chatKey: affinityKey, identity: index => identities?.get(homes[index]) ?? homes[index] });
  if (selected >= 0) load?.reserve(affinityKey, homes[selected], now);
  return selected < 0 ? hash % homes.length : selected;
};

const advanceCodexHomeIndex = (
  state: RuntimeState,
  pool: CodexPoolResolution,
  previousIndex: number,
  reason: string,
  details: Record<string, unknown> = {}
): number => {
  const homes = pool.homes;
  if (homes.length <= 1) return previousIndex;
  const nextIndex = (previousIndex + 1) % homes.length;
  setActiveCodexHomeIndexForPool(state, pool.poolId, nextIndex);
  state.nextCodexHomeIndexesByPool.set(poolKey(pool.poolId), nextIndex);
  const affinityKey = typeof details.affinityKey === 'string' ? details.affinityKey : null;
  if (!affinityKey?.startsWith('prompt:aglit-chat-v1-'))
    stickHomeAssignment(state, pool.poolId, affinityKey, nextIndex, homes);
  console.warn('[ModelProxy] Rotated active Codex home', {
    reason,
    poolId: pool.poolId,
    previousIndex,
    nextIndex,
    previousHome: homes[previousIndex],
    nextHome: homes[nextIndex] ?? null,
    ...details,
  });
  return nextIndex;
};

const rotateActiveCodexHome = (
  config: ServiceConfig,
  state: RuntimeState,
  reason: string,
  details: Record<string, unknown> = {},
  pool: CodexPoolResolution = resolveCodexPool(config, 'default')
): string | null => {
  const homes = pool.homes;
  if (homes.length <= 1) {
    return null;
  }
  const detailedHome = typeof details.codexHome === 'string' ? details.codexHome : null;
  const detailedHomeIndex = detailedHome ? homes.indexOf(detailedHome) : -1;
  const previousIndex =
    detailedHomeIndex >= 0
      ? detailedHomeIndex
      : normalizeActiveCodexHomeIndexForPool(state, pool.poolId, homes.length);
  const nextIndex = advanceCodexHomeIndex(state, pool, previousIndex, reason, details);
  return homes[nextIndex] ?? null;
};

const resolveCodexHomeFailureCooldownMs = (config: ServiceConfig): number => {
  const configured = config.codexHomeFailureCooldownMs;
  return typeof configured === 'number' && Number.isFinite(configured) && configured > 0
    ? configured
    : CODEX_HOME_FAILURE_COOLDOWN_MS;
};

const markCodexHomeFailure = (
  config: ServiceConfig,
  state: RuntimeState,
  codexHome: string,
  kind: CodexHomeFailureKind,
  details: Pick<CodexHomeFailure, 'status' | 'reason'> = {},
  retryAfterHeader: string | null = null
): CodexHomeFailure => {
  const now = Date.now();
  const retryAfterMs = accountRetryAt(retryAfterHeader, now, resolveCodexHomeFailureCooldownMs(config), kind === 'quota_exhausted');
  const failure: CodexHomeFailure = {
    kind,
    retryAfterMs,
    ...details,
  };
  state.codexHomeFailures.set(codexHome, failure);
  console.warn('[ModelProxy] Marked Codex home temporarily unavailable', {
    codexHome,
    kind,
    retryAfter: new Date(retryAfterMs).toISOString(),
    ...details,
  });
  return failure;
};

const clearCodexHomeFailure = (state: RuntimeState, codexHome: string): void => {
  state.codexHomeFailures.delete(codexHome);
};

/** A quota or rate-limit cooldown only orders accounts. When no other account in the pool can
 * take the request, it goes to the provider anyway: the proxy never refuses on its own timer. */
const activeCodexHomeFailure = (
  state: RuntimeState,
  homes: string[],
  codexHome: string,
  now: number,
  retryIfAllCooling = false
): CodexHomeFailure | undefined => {
  const failure = state.codexHomeFailures.get(codexHome);
  if (!failure || failure.retryAfterMs <= now) return undefined;
  // Exhausting the pool does not shorten a provider's Retry-After window.
  if (!retryIfAllCooling || failure.kind !== 'quota_exhausted') return failure;
  return homes.some(other => other !== codexHome &&
    (state.codexHomeFailures.get(other)?.retryAfterMs ?? 0) <= now) ? failure : undefined;
};


const normalizeDispatchSignature = (signature: string): string => {
  const restored = signature.replace(/-/g, '+').replace(/_/g, '/');
  const pad = restored.length % 4 === 0 ? '' : '='.repeat(4 - (restored.length % 4));
  return `${restored}${pad}`;
};

const UNLIMITED_TEAM_TOKENS = 999_999_999_999_999;
type SignedTeamScope = { teamId: string; poolId: string; deviceId: string; dailyTokenLimit: number };
/** Headers of a team-v1 dispatch; their values are bound by the Worker signature. */
const signedTeamScope = (headers: IncomingHttpHeaders): SignedTeamScope | undefined => {
  const teamId = singleHeader(headers, 'x-aglit-team-id');
  const poolId = singleHeader(headers, 'x-aglit-model-account-pool-id');
  const deviceId = singleHeader(headers, 'x-aglit-team-device-id');
  const limitHeader = singleHeader(headers, 'x-aglit-team-daily-token-limit');
  const dailyTokenLimit = limitHeader && /^[1-9][0-9]{0,14}$/.test(limitHeader) ? Number(limitHeader) : NaN;
  if (!teamId || teamId.length > 200 || !deviceId || deviceId.length > 200 || !poolId ||
      !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(poolId) || poolId === 'default' || poolId.startsWith('local') ||
      !Number.isSafeInteger(dailyTokenLimit)) return undefined;
  return { teamId, poolId, deviceId, dailyTokenLimit };
};

const verifyDispatch = (
  req: IncomingMessage,
  body: Buffer,
  config: ServiceConfig,
  allowTeamGateway = false
): { ok: true } | { ok: false; status: number; message: string } => {
  const timestamp = singleHeader(req.headers, 'x-aglit-request-timestamp');
  const nonce = singleHeader(req.headers, 'x-aglit-request-nonce');
  const workerId = singleHeader(req.headers, 'x-aglit-worker-id');
  const deviceId = singleHeader(req.headers, 'x-aglit-device-id');
  const suppliedBodySha = singleHeader(req.headers, 'x-aglit-body-sha256');
  const signedPath = singleHeader(req.headers, 'x-aglit-signed-path');
  const signature = singleHeader(req.headers, 'x-aglit-request-signature');
  const algorithm = singleHeader(req.headers, 'x-aglit-signature-algorithm');
  const version = singleHeader(req.headers, 'x-aglit-signature-version');
  if (!timestamp || !nonce || !suppliedBodySha || !signature || (!workerId && !deviceId)) {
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
  if ((version !== 'v1' && version !== 'v2' && version !== 'v3' && version !== TEAM_POOL_SIGNATURE_VERSION) ||
      algorithm !== 'RSA-SHA256') {
    return { ok: false, status: 401, message: 'Unsupported dispatch signature algorithm.' };
  }
  const localPoolId = singleHeader(req.headers, 'x-aglit-model-account-pool-id');
  const localOwnerId = singleHeader(req.headers, 'x-aglit-authenticated-user-id');
  const localGrantId = singleHeader(req.headers, 'x-aglit-local-grant-id');
  const localSessionId = singleHeader(req.headers, 'x-aglit-session-id');
  if (localPoolId?.startsWith('local:') && version !== 'v3') {
    return { ok: false, status: 401, message: 'Local dispatch requires device-local signing.' };
  }
  if (
    version === 'v3' &&
    (!workerId ||
      !localPoolId?.startsWith('local:') ||
      !localOwnerId ||
      !localGrantId ||
      !localSessionId ||
      deviceId)
  ) {
    return { ok: false, status: 401, message: 'Invalid local grant dispatch scope.' };
  }
  if (version === 'v2' && (!workerId || !localPoolId?.startsWith('local:') || !localOwnerId)) {
    return { ok: false, status: 401, message: 'Invalid local account dispatch scope.' };
  }
  const team = version === TEAM_POOL_SIGNATURE_VERSION ? signedTeamScope(req.headers) : undefined;
  if (version === TEAM_POOL_SIGNATURE_VERSION && (!workerId || deviceId || !team ||
      !config.teamPoolIds?.includes(team.poolId))) {
    return { ok: false, status: 401, message: 'Invalid team pool dispatch scope.' };
  }

  const path = signedPath ?? requestUrl;
  const normalizedSignature = normalizeDispatchSignature(signature);
  if (deviceId) return { ok: false, status: 401, message: 'Configure a device-local signer and owner grant before dispatch.' };

  const canonical = buildCanonicalDispatch({
    method: req.method || 'GET',
    path,
    timestamp,
    nonce,
    workerId: workerId as string,
    bodySha256: actualBodySha,
    localOwnerId: version === 'v2' || version === 'v3' ? localOwnerId! : undefined,
    localPoolId: version === 'v2' || version === 'v3' ? localPoolId! : undefined,
    localGrantId: version === 'v3' ? localGrantId! : undefined,
    localSessionId: version === 'v3' ? localSessionId! : undefined,
    ...(team ? { teamId: team.teamId, teamPoolId: team.poolId, teamDeviceId: team.deviceId,
      teamDailyTokenLimit: team.dailyTokenLimit } : {}),
  });
  if (version === 'v3') {
    const localKey = config.localSignerPublicKey?.trim();
    if (
      !localKey ||
      normalizePublicKeyMaterial(localKey) ===
        normalizePublicKeyMaterial(TRUSTED_WORKER_PUBLIC_KEY) ||
      (config.trustedWorkerPublicKey &&
        normalizePublicKeyMaterial(localKey) ===
          normalizePublicKeyMaterial(config.trustedWorkerPublicKey)) ||
      !verifyRsaSha256(localKey, canonical, normalizedSignature)
    ) {
      return { ok: false, status: 401, message: 'Invalid device-local dispatch signature.' };
    }
    return { ok: true };
  }
  const configuredWorkerKey = config.trustedWorkerPublicKey
    ? normalizePublicKeyMaterial(config.trustedWorkerPublicKey)
    : '';
  const committedWorkerKey = normalizePublicKeyMaterial(TRUSTED_WORKER_PUBLIC_KEY);
  const workerSignatureMatches =
    verifyRsaSha256(committedWorkerKey, canonical, normalizedSignature) ||
    (configuredWorkerKey !== '' &&
      configuredWorkerKey !== committedWorkerKey &&
      verifyRsaSha256(configuredWorkerKey, canonical, normalizedSignature));
  if (!workerSignatureMatches && allowTeamGateway && team &&
      singleHeader(req.headers, 'x-aglit-company-id') === team.teamId) {
    const key = config.teamGatewayKeys?.[team.poolId]?.[team.teamId];
    const pathname = new URL(path, 'http://model-proxy.local').pathname;
    const catalog = req.method === 'GET' && ['/v1/models', '/backend-api/codex/models'].includes(pathname);
    const inference = req.method === 'POST' && ['/v1/responses', '/backend-api/codex/responses'].includes(pathname);
    if ((catalog || inference) && key && verifyRsaSha256(key, canonical, normalizedSignature)) return { ok: true };
  }
  if (!workerSignatureMatches) {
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
    'cookie',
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
    'x-aglit-device-host',
    'x-aglit-device-id',
    'x-aglit-dispatch-id',
    'x-aglit-local-grant-id',
    'x-aglit-request-nonce',
    'x-aglit-request-signature',
    'x-aglit-request-timestamp',
    'x-aglit-session-id',
    'x-aglit-signed-path',
    'x-aglit-signature-algorithm',
    'x-aglit-signature-version',
    'x-aglit-workspace-id',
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
    if (
      lowerKey.startsWith(':') ||
      blocked.has(lowerKey) ||
      lowerKey.startsWith('cf-') ||
      value === undefined
    ) {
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

const stripSignedProxyHeadersForUpgrade = (
  headers: IncomingHttpHeaders
): Record<string, string | string[]> => {
  const forwarded: Record<string, string | string[]> = {};
  const blocked = new Set([
    'authorization',
    'content-length',
    'host',
    'cookie',
    'proxy-authenticate',
    'proxy-authorization',
    'x-aglit-authenticated-user-id',
    'x-aglit-authenticated-user-email',
    'x-aglit-body-sha256',
    'x-aglit-company-id',
    'x-aglit-company-tier',
    'x-aglit-device-host',
    'x-aglit-device-id',
    'x-aglit-dispatch-id',
    'x-aglit-local-grant-id',
    'x-aglit-request-nonce',
    'x-aglit-request-signature',
    'x-aglit-request-timestamp',
    'x-aglit-session-id',
    'x-aglit-signed-path',
    'x-aglit-signature-algorithm',
    'x-aglit-signature-version',
    'x-aglit-workspace-id',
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
    forwarded[key] = value;
  }
  return forwarded;
};

const copyHeaders = (source: Headers, res: ServerResponse) => {
  const blocked = new Set([
    'connection',
    'keep-alive',
    'proxy-authenticate',
    'proxy-authorization',
    'te',
    'trailer',
    'transfer-encoding',
    'upgrade',
  ]);
  source.forEach((value, key) => {
    const lowerKey = key.toLowerCase();
    if (lowerKey === 'content-encoding' || lowerKey === 'content-length' || blocked.has(lowerKey)) {
      return;
    }
    res.setHeader(key, value);
  });
};

const writeResponseChunk = async (res: ServerResponse, chunk: Buffer): Promise<boolean> => {
  if (res.destroyed || res.writableEnded) return false;
  if (res.write(chunk)) return true;
  await Promise.race([once(res, 'drain'), once(res, 'close')]);
  return !res.destroyed && !res.writableEnded;
};

const customToolNamesByRequest = new WeakMap<IncomingMessage, Set<string>>();

const pipeUpstreamResponse = async (
  req: IncomingMessage,
  res: ServerResponse,
  upstream: globalThis.Response,
  responseMetrics: ResponseMetrics,
  options: { rewriteFunctionCallsToCustomTools?: boolean } = {}
): Promise<void> => {
  const response = options.rewriteFunctionCallsToCustomTools
    ? wrapUpstreamResponseForCodexMcp(upstream, customToolNamesByRequest.get(req) ?? new Set())
    : upstream;
  res.statusCode = response.status;
  copyHeaders(response.headers, res);
  if (options.rewriteFunctionCallsToCustomTools) {
    res.setHeader('x-aglit-codex-mcp-rewrite', '1');
  }
  if (!response.body) {
    res.end();
    return;
  }

  const reader = response.body.getReader();
  let upstreamCompleted = false;
  let downstreamClosed = false;
  let cancelPromise: Promise<void> | null = null;
  const cancelUpstream = (reason: string): Promise<void> => {
    if (upstreamCompleted) return Promise.resolve();
    cancelPromise ||= reader.cancel(reason).catch(() => undefined);
    return cancelPromise;
  };
  const onRequestAborted = () => {
    downstreamClosed = true;
    void cancelUpstream('Downstream request aborted.');
  };
  const onResponseClosed = () => {
    if (res.writableEnded) return;
    downstreamClosed = true;
    void cancelUpstream('Downstream response closed.');
  };
  const onResponseError = () => {
    downstreamClosed = true;
    void cancelUpstream('Downstream response errored.');
  };
  req.once('aborted', onRequestAborted);
  res.once('close', onResponseClosed);
  res.once('error', onResponseError);

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        upstreamCompleted = !downstreamClosed;
        break;
      }
      const chunk = Buffer.from(value);
      recordResponseChunk(responseMetrics, chunk);
      if (!(await writeResponseChunk(res, chunk))) {
        downstreamClosed = true;
        break;
      }
    }
    if (upstreamCompleted) {
      finalizeResponseMetrics(responseMetrics);
      // A Responses stream ending without a terminal event is a model failure,
      // even though its HTTP headers have already reported success.
      if (
        response.status === 200 &&
        response.headers.get('content-type')?.includes('text/event-stream') &&
        new URL(req.url ?? '/', 'http://localhost').pathname.endsWith('/responses') &&
        !responseMetrics.responseTerminal &&
        !responseMetrics.responseError &&
        !downstreamClosed && !res.destroyed && !res.writableEnded
      ) {
        const chunk = Buffer.from('\n\ndata: ' + JSON.stringify({
          type: 'error', code: 'stream_incomplete',
          message: 'Upstream model stream closed before response.completed.',
        }) + '\n\n');
        recordResponseChunk(responseMetrics, chunk);
        await writeResponseChunk(res, chunk);
      }
      if (!res.destroyed && !res.writableEnded) res.end();
    }
  } catch (error) {
    if (!downstreamClosed) {
      console.warn('[ModelProxy] Upstream response stream failed', {
        message: error instanceof Error ? error.message : String(error),
        cause:
          error instanceof Error && 'cause' in error
            ? String((error as Error & { cause?: unknown }).cause)
            : null,
        headersSent: res.headersSent,
        status: upstream.status,
      });
    }
    if (!downstreamClosed && !res.destroyed && !res.writableEnded) {
      if (!res.headersSent) {
        for (const headerName of res.getHeaderNames()) res.removeHeader(headerName);
        json(res, 502, {
          error: 'Bad Gateway',
          message: 'Upstream response stream disconnected before delivering data.',
        });
      } else {
        if (
          response.headers.get('content-type')?.includes('text/event-stream') &&
          new URL(req.url ?? '/', 'http://localhost').pathname.endsWith('/responses') &&
          !responseMetrics.responseTerminal && !responseMetrics.responseError
        ) {
          const chunk = Buffer.from('\n\ndata: ' + JSON.stringify({
            type: 'error', code: 'upstream_stream_error',
            message: 'Upstream model stream disconnected before completion.',
          }) + '\n\n');
          recordResponseChunk(responseMetrics, chunk);
          await writeResponseChunk(res, chunk);
          res.end();
        } else {
          res.destroy(error instanceof Error ? error : undefined);
        }
      }
    }
  } finally {
    req.removeListener('aborted', onRequestAborted);
    res.removeListener('close', onResponseClosed);
    res.removeListener('error', onResponseError);
    if (!upstreamCompleted) await cancelUpstream('Response forwarding stopped before completion.');
    try {
      reader.releaseLock();
    } catch {
      // The reader can already be detached after an upstream transport failure.
    }
  }
};

type CodexAuthJson = {
  tokens?: {
    access_token?: unknown;
    refresh_token?: unknown;
    id_token?: unknown;
    expires_at?: unknown;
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

export const codexAccessTokenExpiresSoon = (accessToken: string | null): boolean => {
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

// A native session coalesces concurrent calls, but subsequent account checks
// can immediately retry the same rejected grant, even after the session closes.
// Keep only a bounded, process-local digest. A new grant bypasses the delay.
const nativeRefreshRetryAt = new Map<string, number>();
const refreshGrantKey = (token: string) => createHash('sha256').update(token).digest('hex');

export function isCustomerCodexRefreshDeferred(refreshToken: string): boolean {
  return (nativeRefreshRetryAt.get(refreshGrantKey(refreshToken)) ?? 0) > Date.now();
}

const refreshCodexAuthTokenDirect = async (
  config: ServiceConfig,
  codexHome?: string,
  persist?: (credential: Buffer) => Promise<void>
): Promise<boolean> => {
  const authJson = readCodexAuthJson(config, codexHome);
  const refreshToken =
    typeof authJson?.tokens?.refresh_token === 'string' ? authJson.tokens.refresh_token.trim() : '';
  if (!authJson || !refreshToken) {
    return false;
  }

  const grant = persist ? refreshGrantKey(refreshToken) : null;
  if (grant && (nativeRefreshRetryAt.get(grant) ?? 0) > Date.now()) return false;
  const deferNativeRefresh = (response?: globalThis.Response) => {
    if (!grant) return;
    const now = Date.now();
    const rejected = response && [400, 401, 403].includes(response.status);
    const delay = rejected ? resolveCodexHomeFailureCooldownMs(config) : CODEX_REFRESH_TIMEOUT_MS;
    const retryAt = accountRetryAt(response?.headers.get('retry-after') ?? null, now, delay, false);
    for (const [key, until] of nativeRefreshRetryAt) {
      if (until <= now || nativeRefreshRetryAt.size >= 256) nativeRefreshRetryAt.delete(key);
    }
    nativeRefreshRetryAt.set(grant, Math.max(now + delay, retryAt));
  };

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
    deferNativeRefresh();
    if (persist) console.warn('[CodexRefresh] Provider exchange unavailable');
    else console.warn('[ModelProxy] Direct Codex auth token refresh failed', {
      message: error instanceof Error ? error.message : String(error),
    });
    return false;
  } finally {
    clearTimeout(timeout);
  }

  if (persist && !response.ok) {
    deferNativeRefresh(response);
    await response.body?.cancel().catch(() => undefined);
    console.warn('[CodexRefresh] Provider rejected refresh', { status: response.status });
    return false;
  }
  if (grant) nativeRefreshRetryAt.delete(grant);
  const text = await response.text().catch(() => '');
  if (!response.ok) {
    const errorSummary = summarizeErrorBody(text);
    if (!persist) console.warn('[ModelProxy] Direct Codex auth token refresh was rejected', {
      status: response.status,
      ...errorSummary,
    });
    return false;
  }

  let payload: { access_token?: unknown; refresh_token?: unknown; id_token?: unknown } = {};
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    if (!persist) console.warn('[ModelProxy] Direct Codex auth token refresh returned invalid JSON.');
    return false;
  }
  const accessToken =
    typeof payload.access_token === 'string' && payload.access_token.trim()
      ? payload.access_token.trim()
      : null;
  if (!accessToken) {
    if (!persist) console.warn('[ModelProxy] Direct Codex auth token refresh response was missing access_token.');
    return false;
  }

  const nextAuthJson: CodexAuthJson = {
    ...authJson,
    tokens: {
      ...(authJson.tokens || {}),
      access_token: accessToken,
      ...(typeof payload.id_token === 'string' && payload.id_token.trim()
        ? { id_token: payload.id_token.trim() } : {}),
      refresh_token:
        typeof payload.refresh_token === 'string' && payload.refresh_token.trim()
          ? payload.refresh_token.trim()
          : refreshToken,
    },
    last_refresh: new Date().toISOString(),
  };
  try {
    const bytes = Buffer.from(JSON.stringify(nextAuthJson, null, 2));
    try {
      if (persist) await persist(bytes);
      else writeFileSync(resolveCodexAuthPath(config, codexHome), bytes);
    } finally { bytes.fill(0); }
    return true;
  } catch (error) {
    if (persist) console.warn('[CodexRefresh] Rotated credential failed native binding or write validation');
    else console.warn('[ModelProxy] Failed to persist refreshed Codex auth token', {
      message: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
};


/** Existing official refresh exchange, with the guest's native receipt writer
 * replacing direct file writes. No configurable URL, CLI fallback or logging. */
export function refreshCustomerCodexSession(home: string, persist: (credential: Buffer) => Promise<void>): Promise<boolean> {
  return refreshCodexAuthTokenDirect({ host: '127.0.0.1', port: 0, upstreamBaseUrl: null,
    upstreamAuthorization: null, codexHome: home, codexRefreshProbeEnabled: false }, home, persist);
}

const refreshCodexAuthToken = async (
  config: ServiceConfig,
  codexHome?: string
): Promise<boolean> => {
  if (config.localCodexRefresh) {
    if (!config.localAccountScoped || codexHome !== config.localCodexRefresh.home) return false;
    return config.localCodexRefresh.refresh();
  }
  const refreshKey = codexHome || config.codexHome || `${process.env.HOME}/.codex`;
  const existing = codexTokenRefreshPromises.get(refreshKey);
  if (existing) {
    return existing;
  }
  const refreshPromise = (async () => {
    if (await refreshCodexAuthTokenDirect(config, codexHome)) {
      return true;
    }
    if (!config.codexRefreshProbeEnabled) {
      console.warn('[ModelProxy] Skipping Codex auth refresh probe because it is disabled.');
      return false;
    }
    return runCodexRefreshProbe(config, codexHome);
  })().finally(() => {
    codexTokenRefreshPromises.delete(refreshKey);
  });
  codexTokenRefreshPromises.set(refreshKey, refreshPromise);
  return refreshPromise;
};

const CODEX_CHATGPT_ACCOUNT_MODEL_UNSUPPORTED_RE =
  /not supported when using codex with a chatgpt account/i;
const parseQuotaFailureSignal = (
  status: number,
  responseBody: string,
  statusText = ''
): { shouldRotate: boolean; reason: string | null } => {
  const statusReason = quotaFailureReasonFromValue(statusText);
  if (status === 429) {
    return { shouldRotate: true, reason: statusReason || 'http_429' };
  }
  if (statusReason && (status === 403 || status === 400)) {
    return { shouldRotate: true, reason: statusReason };
  }
  if (!responseBody.trim()) {
    return { shouldRotate: false, reason: statusReason };
  }
  const structuredQuotaReason = detectStructuredQuotaFailure(responseBody);
  if (structuredQuotaReason) {
    return { shouldRotate: true, reason: structuredQuotaReason };
  }
  const haystack = `${responseBody}\n${statusText}`.toLowerCase();
  const matchedReason =
    [
      'insufficient_quota',
      'too many requests',
      'rate limit',
      'rate_limit',
      'retry limit',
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

const authFailureReasonFromValue = (value: unknown): string | null => {
  if (typeof value !== 'string' || !value.trim()) {
    return null;
  }
  const haystack = value.toLowerCase();
  return (
    [
      'refresh_token_reused',
      'invalid_grant',
      'invalid_access_token',
      'invalid_token',
      'access token expired',
      'token expired',
      'token is expired',
      'token revoked',
      'token revok',
      'authentication failed',
      'not authenticated',
      'unauthorized',
      'authorization denied',
      'permission denied',
      'insufficient_permission',
      'insufficient permissions',
      'account disabled',
      'account inactive',
      'account revoked',
    ].find(term => haystack.includes(term)) || null
  );
};

const structuredAuthFailureReason = (value: unknown): string | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const directReason =
    authFailureReasonFromValue(record.code) ||
    authFailureReasonFromValue(record.type) ||
    authFailureReasonFromValue(record.message) ||
    authFailureReasonFromValue(record.error) ||
    authFailureReasonFromValue(record.error_description) ||
    authFailureReasonFromValue(record.errorCode) ||
    authFailureReasonFromValue(record.error_type);
  if (directReason) {
    return directReason;
  }
  return structuredAuthFailureReason(record.error) || structuredAuthFailureReason(record.response);
};

const parseAuthFailureSignal = (
  status: number,
  responseBody: string,
  statusText = ''
): { shouldRotate: boolean; reason: string | null } => {
  if (status === 401) {
    return { shouldRotate: true, reason: 'http_401' };
  }
  const textualReason =
    authFailureReasonFromValue(statusText) || authFailureReasonFromValue(responseBody);
  if (textualReason && status >= 400 && status < 500) {
    return { shouldRotate: true, reason: textualReason };
  }
  if (!responseBody.trim()) {
    return { shouldRotate: false, reason: authFailureReasonFromValue(statusText) };
  }
  try {
    const structuredReason = structuredAuthFailureReason(JSON.parse(responseBody));
    if (structuredReason && status >= 400 && status < 500) {
      return { shouldRotate: true, reason: structuredReason };
    }
  } catch {
    // Ignore parse failures and fall through.
  }
  return { shouldRotate: false, reason: textualReason };
};

const parseCodexModelCompatibilityFailureSignal = (
  status: number,
  responseBody: string,
  statusText = ''
): { shouldRotate: boolean; reason: string | null } => {
  if (status !== 400) {
    return { shouldRotate: false, reason: null };
  }
  const haystack = `${responseBody}\n${statusText}`;
  if (!CODEX_CHATGPT_ACCOUNT_MODEL_UNSUPPORTED_RE.test(haystack)) {
    return { shouldRotate: false, reason: null };
  }
  return { shouldRotate: true, reason: 'chatgpt_account_model_unsupported' };
};

const quotaFailureReasonFromValue = (value: unknown): string | null => {
  if (typeof value !== 'string' || !value.trim()) {
    return null;
  }
  const haystack = value.toLowerCase();
  return (
    [
      'insufficient_quota',
      'too many requests',
      'rate limit',
      'rate_limit',
      'retry limit',
      'quota',
      'usage limit',
      'billing',
      'credit balance',
      'credits',
      'monthly usage',
      'spending limit',
    ].find(term => haystack.includes(term)) || null
  );
};

const structuredErrorQuotaReason = (value: unknown): string | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const record = value as Record<string, unknown>;
  const directReason =
    quotaFailureReasonFromValue(record.code) ||
    quotaFailureReasonFromValue(record.type) ||
    quotaFailureReasonFromValue(record.message);
  if (directReason) {
    return directReason;
  }
  return structuredErrorQuotaReason(record.error) || structuredErrorQuotaReason(record.response);
};

const detectStructuredQuotaFailure = (responseBody: string): string | null => {
  const parseStructuredPayload = (payload: string): string | null => {
    try {
      const parsed = JSON.parse(payload) as unknown;
      return structuredErrorQuotaReason(parsed);
    } catch {
      return null;
    }
  };

  const jsonReason = parseStructuredPayload(responseBody);
  if (jsonReason) {
    return jsonReason;
  }

  for (const line of responseBody.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) {
      continue;
    }
    const data = trimmed.slice('data:'.length).trim();
    if (!data || data === '[DONE]') {
      continue;
    }
    const sseReason = parseStructuredPayload(data);
    if (sseReason) {
      return sseReason;
    }
  }

  return null;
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
  if (
    upstream.pathname === '/backend-api/codex/models' &&
    !upstream.searchParams.has('client_version')
  ) {
    const codexClientVersion = resolveCodexClientVersion(config);
    if (codexClientVersion) {
      upstream.searchParams.set('client_version', codexClientVersion);
    }
  }
  return upstream;
};

const resolveCodexRootUrl = (requestPath: string, config: ServiceConfig): URL => {
  const baseUrl = new URL(config.codexBackendBaseUrl || 'https://chatgpt.com/backend-api/codex');
  return new URL(requestPath, `${baseUrl.origin}/`);
};

const resolveNativeCodexBackendUrl = (
  requestUrl: string | undefined,
  config: ServiceConfig
): URL => {
  const incoming = new URL(requestUrl || '/', 'http://model-proxy.local');
  return resolveCodexRootUrl(`${incoming.pathname}${incoming.search}`, config);
};

const resolveCodexResponsesWebSocketUrl = (requestUrl: URL): URL => {
  const upstream = new URL('/backend-api/codex/responses', CODEX_CHATGPT_BASE_URL);
  requestUrl.searchParams.forEach((value, key) => upstream.searchParams.append(key, value));
  return upstream;
};

const resolveChatGptAccountId = (accessToken: string | null): string | null => {
  if (!accessToken) {
    return null;
  }
  const authClaims = decodeJwtPayload(accessToken)?.['https://api.openai.com/auth'];
  if (!authClaims || typeof authClaims !== 'object' || Array.isArray(authClaims)) {
    return null;
  }
  return stringField((authClaims as Record<string, unknown>).chatgpt_account_id);
};

const applyManagedCodexAuthHeaders = (headers: Headers, token: string): void => {
  headers.set('Authorization', `Bearer ${token}`);
  headers.set('OAI-Product-Sku', 'codex');
  const accountId = resolveChatGptAccountId(token);
  if (accountId) {
    headers.set('ChatGPT-Account-Id', accountId);
  }
};

const applyManagedCodexAuthHeaderRecord = (
  headers: Record<string, string | string[]>,
  token: string
): void => {
  headers.Authorization = `Bearer ${token}`;
  headers['OAI-Product-Sku'] = 'codex';
  const accountId = resolveChatGptAccountId(token);
  if (accountId) {
    headers['ChatGPT-Account-Id'] = accountId;
  }
};

const findNumberByKey = (
  value: unknown,
  predicate: (key: string) => boolean,
  depth = 0
): number | null => {
  if (!value || typeof value !== 'object' || depth > 6) {
    return null;
  }
  const record = value as Record<string, unknown>;
  for (const [key, candidate] of Object.entries(record)) {
    if (predicate(key.toLowerCase())) {
      if (typeof candidate === 'number' && Number.isFinite(candidate)) {
        return candidate;
      }
      if (typeof candidate === 'string') {
        const parsed = Number.parseFloat(candidate.replace(/,/g, ''));
        if (Number.isFinite(parsed)) {
          return parsed;
        }
      }
    }
  }
  for (const candidate of Object.values(record)) {
    const nested = findNumberByKey(candidate, predicate, depth + 1);
    if (nested !== null) {
      return nested;
    }
  }
  return null;
};

const recordValue = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const numericValue = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number.parseFloat(value.replace(/,/g, ''));
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

const normalizeRateLimitWindow = (value: unknown): Record<string, unknown> | null => {
  const window = recordValue(value);
  if (!window) {
    return null;
  }
  const resetAfterSeconds = numericValue(window.reset_after_seconds ?? window.resetAfterSeconds);
  const resetAtSeconds = numericValue(window.reset_at ?? window.resetsAt ?? window.resetAt);
  return {
    usedPercent: numericValue(window.used_percent ?? window.usedPercent),
    windowSeconds: numericValue(window.limit_window_seconds ?? window.windowSeconds),
    resetAfterSeconds,
    resetAt:
      resetAtSeconds === null
        ? null
        : new Date(
            resetAtSeconds > 10_000_000_000 ? resetAtSeconds : resetAtSeconds * 1000
          ).toISOString(),
  };
};

const normalizeAccountStatusPayload = (payload: unknown): Record<string, unknown> => {
  const record = recordValue(payload);
  const rateLimit = recordValue(record?.rate_limit ?? record?.rateLimit);
  const credits = recordValue(record?.credits);
  const resetCredits = recordValue(
    record?.rate_limit_reset_credits ?? record?.rateLimitResetCredits
  );
  return {
    hourly: {
      limit: findNumberByKey(payload, key => key.includes('hour') && key.includes('limit')),
      used: findNumberByKey(
        payload,
        key => key.includes('hour') && (key.includes('used') || key.includes('usage'))
      ),
      remaining: findNumberByKey(
        payload,
        key =>
          key.includes('hour') &&
          (key.includes('remain') || key.includes('available') || key.includes('left'))
      ),
    },
    weekly: {
      limit: findNumberByKey(payload, key => key.includes('week') && key.includes('limit')),
      used: findNumberByKey(
        payload,
        key => key.includes('week') && (key.includes('used') || key.includes('usage'))
      ),
      remaining: findNumberByKey(
        payload,
        key =>
          key.includes('week') &&
          (key.includes('remain') || key.includes('available') || key.includes('left'))
      ),
    },
    rateLimit: {
      allowed: typeof rateLimit?.allowed === 'boolean' ? rateLimit.allowed : null,
      limitReached:
        typeof rateLimit?.limit_reached === 'boolean'
          ? rateLimit.limit_reached
          : typeof rateLimit?.limitReached === 'boolean'
            ? rateLimit.limitReached
            : null,
      primaryWindow: normalizeRateLimitWindow(
        rateLimit?.primary_window ?? rateLimit?.primaryWindow
      ),
      secondaryWindow: normalizeRateLimitWindow(
        rateLimit?.secondary_window ?? rateLimit?.secondaryWindow
      ),
    },
    credits: {
      hasCredits:
        typeof credits?.has_credits === 'boolean'
          ? credits.has_credits
          : typeof credits?.hasCredits === 'boolean'
            ? credits.hasCredits
            : null,
      unlimited: typeof credits?.unlimited === 'boolean' ? credits.unlimited : null,
      balance: numericValue(credits?.balance),
      overageLimitReached:
        typeof credits?.overage_limit_reached === 'boolean'
          ? credits.overage_limit_reached
          : typeof credits?.overageLimitReached === 'boolean'
            ? credits.overageLimitReached
            : null,
      resetCreditsAvailable: numericValue(
        resetCredits?.available_count ?? resetCredits?.availableCount
      ),
      remaining: findNumberByKey(
        payload,
        key =>
          key.includes('credit') &&
          (key.includes('remain') ||
            key.includes('available') ||
            key.includes('balance') ||
            key.includes('left'))
      ),
      limit: findNumberByKey(payload, key => key.includes('credit') && key.includes('limit')),
    },
  };
};

const sanitizeStatusPayload = (value: unknown, depth = 0): unknown => {
  if (!value || typeof value !== 'object' || depth > 8) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 100).map(item => sanitizeStatusPayload(item, depth + 1));
  }
  const sanitized: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    const lowerKey = key.toLowerCase();
    if (
      lowerKey.includes('token') ||
      lowerKey.includes('secret') ||
      lowerKey.includes('password') ||
      lowerKey.includes('cookie') ||
      lowerKey.includes('authorization')
    ) {
      sanitized[key] = '[redacted]';
      continue;
    }
    sanitized[key] = sanitizeStatusPayload(nested, depth + 1);
  }
  return sanitized;
};

const fetchJsonWithTimeout = async (
  url: URL,
  headers: Headers
): Promise<{ status: number; ok: boolean; payload: unknown }> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), STATUS_UPSTREAM_TIMEOUT_MS);
  try {
    const response = await fetch(url, { method: 'GET', headers, signal: controller.signal });
    const text = await response.text().catch(() => '');
    let payload: unknown = text;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = text.slice(0, 2_000);
    }
    return { status: response.status, ok: response.ok, payload };
  } finally {
    clearTimeout(timeout);
  }
};

const normalizedNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

const normalizedRecordField = (value: unknown, key: string): Record<string, unknown> | null => {
  const record = recordValue(value);
  return recordValue(record?.[key]);
};

const averageKnownNumbers = (values: Array<number | null>): number | null => {
  const known = values.filter((value): value is number => typeof value === 'number');
  if (known.length === 0) {
    return null;
  }
  return known.reduce((sum, value) => sum + value, 0) / known.length;
};

const sumKnownNumbers = (values: Array<number | null>): number | null => {
  const known = values.filter((value): value is number => typeof value === 'number');
  if (known.length === 0) {
    return null;
  }
  return known.reduce((sum, value) => sum + value, 0);
};

const aggregatePoolStatus = (
  accounts: Array<{ available?: unknown; normalized?: unknown }>
): Record<string, unknown> => {
  const normalizedAccounts = accounts
    .map(account => recordValue(account.normalized))
    .filter((value): value is Record<string, unknown> => Boolean(value));
  const hourly = normalizedAccounts.map(account => normalizedRecordField(account, 'hourly'));
  const weekly = normalizedAccounts.map(account => normalizedRecordField(account, 'weekly'));
  const credits = normalizedAccounts.map(account => normalizedRecordField(account, 'credits'));
  const rateLimits = normalizedAccounts.map(account => normalizedRecordField(account, 'rateLimit'));
  const primaryWindows = rateLimits.map(rateLimit =>
    normalizeRateLimitWindow(rateLimit?.primaryWindow)
  );
  const secondaryWindows = rateLimits.map(rateLimit =>
    normalizeRateLimitWindow(rateLimit?.secondaryWindow)
  );
  const availableAccounts = accounts.filter(account => account.available === true).length;
  const accountCount = accounts.length;
  return {
    accountCount,
    availableAccounts,
    unavailableAccounts: Math.max(0, accountCount - availableAccounts),
    hourly: {
      limit: sumKnownNumbers(hourly.map(window => normalizedNumber(window?.limit))),
      used: sumKnownNumbers(hourly.map(window => normalizedNumber(window?.used))),
      remaining: sumKnownNumbers(hourly.map(window => normalizedNumber(window?.remaining))),
    },
    weekly: {
      limit: sumKnownNumbers(weekly.map(window => normalizedNumber(window?.limit))),
      used: sumKnownNumbers(weekly.map(window => normalizedNumber(window?.used))),
      remaining: sumKnownNumbers(weekly.map(window => normalizedNumber(window?.remaining))),
    },
    rateLimit: {
      allowed: accounts.length > 0 ? accounts.some(account => account.available === true) : null,
      limitReached:
        rateLimits.length > 0
          ? rateLimits.every(rateLimit => rateLimit?.limitReached === true)
          : null,
      primaryWindow: {
        averageUsedPercent: averageKnownNumbers(
          primaryWindows.map(window => normalizedNumber(window?.usedPercent))
        ),
      },
      secondaryWindow: {
        averageUsedPercent: averageKnownNumbers(
          secondaryWindows.map(window => normalizedNumber(window?.usedPercent))
        ),
      },
    },
    credits: {
      balance: sumKnownNumbers(credits.map(credit => normalizedNumber(credit?.balance))),
      remaining: sumKnownNumbers(credits.map(credit => normalizedNumber(credit?.remaining))),
      hasCredits: credits.length > 0 ? credits.some(credit => credit?.hasCredits === true) : null,
      unlimited: credits.length > 0 ? credits.some(credit => credit?.unlimited === true) : null,
    },
  };
};

const fetchCodexHomeAccountStatus = async (
  config: ServiceConfig,
  pool: CodexPoolResolution,
  activeIndex: number,
  activeHome: string,
  accountId: string | null
): Promise<Record<string, unknown>> => {
  let accessToken = resolveCodexAccessToken(config, activeHome);
  if (codexAccessTokenExpiresSoon(accessToken)) {
    await refreshCodexAuthToken(config, activeHome);
    accessToken = resolveCodexAccessToken(config, activeHome);
  }
  if (!accessToken) {
    return {
      available: false,
      source: 'codex_backend',
      poolId: pool.poolId,
      requestedPoolId: pool.requestedPoolId,
      accountId,
      codexHomeIndex: activeIndex,
      error: 'Codex auth token is unavailable for the active Codex home.',
    };
  }

  const buildStatusHeaders = (token: string): Headers => {
    const headers = new Headers({
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'OAI-Product-Sku': 'codex',
    });
    const accountId = resolveChatGptAccountId(token);
    if (accountId) {
      headers.set('ChatGPT-Account-Id', accountId);
    }
    return headers;
  };
  const candidates = [
    { source: 'codex_usage', url: resolveCodexRootUrl('/backend-api/api/codex/usage', config) },
    { source: 'wham_usage', url: resolveCodexRootUrl('/backend-api/wham/usage', config) },
    { source: 'codex_backend_status', url: resolveCodexBackendUrl('/status', config) },
  ];
  const attempts: Array<{ source: string; statusCode?: number; available: boolean }> = [];
  let lastResult: { source: string; status: number; ok: boolean; payload: unknown } | null = null;
  try {
    for (let refreshAttempts = 0; refreshAttempts < 2; refreshAttempts += 1) {
      const headers = buildStatusHeaders(accessToken);
      let sawUnauthorized = false;
      for (const candidate of candidates) {
        const result = await fetchJsonWithTimeout(candidate.url, headers);
        attempts.push({
          source: refreshAttempts === 0 ? candidate.source : `${candidate.source}_after_refresh`,
          statusCode: result.status,
          available: result.ok,
        });
        lastResult = { source: candidate.source, ...result };
        if (result.status === 401) {
          sawUnauthorized = true;
        }
        if (!result.ok) {
          continue;
        }
        return {
          available: true,
          source: candidate.source,
          poolId: pool.poolId,
          requestedPoolId: pool.requestedPoolId,
          accountId,
          statusCode: result.status,
          codexHomeIndex: activeIndex,
          normalized: normalizeAccountStatusPayload(result.payload),
          payload: sanitizeStatusPayload(result.payload),
          attempts,
        };
      }
      if (!sawUnauthorized || refreshAttempts > 0) {
        break;
      }
      if (!(await refreshCodexAuthToken(config, activeHome))) {
        break;
      }
      const refreshedAccessToken = resolveCodexAccessToken(config, activeHome);
      if (!refreshedAccessToken) {
        break;
      }
      accessToken = refreshedAccessToken;
    }

    const result = lastResult;
    return {
      available: false,
      source: result?.source ?? 'codex_usage',
      poolId: pool.poolId,
      requestedPoolId: pool.requestedPoolId,
      accountId,
      statusCode: result?.status ?? null,
      codexHomeIndex: activeIndex,
      normalized: normalizeAccountStatusPayload(result?.payload),
      payload: sanitizeStatusPayload(result?.payload),
      attempts,
    };
  } catch (error) {
    return {
      available: false,
      source: 'codex_usage',
      poolId: pool.poolId,
      requestedPoolId: pool.requestedPoolId,
      accountId,
      codexHomeIndex: activeIndex,
      error: error instanceof Error ? error.message : String(error),
      attempts,
    };
  }
};

const fetchCodexAccountStatus = async (
  config: ServiceConfig,
  runtimeState: RuntimeState,
  pool: CodexPoolResolution
): Promise<Record<string, unknown>> => {
  const codexHomes = pool.homes;
  if (codexHomes.length === 0) {
    return {
      available: false,
      source: 'codex_backend',
      poolId: pool.poolId,
      requestedPoolId: pool.requestedPoolId,
      error: 'Codex auth token is unavailable for the model proxy.',
    };
  }
  const activeIndex = normalizeActiveCodexHomeIndexForPool(
    runtimeState,
    pool.poolId,
    codexHomes.length
  );
  const accountIds = pool.accountIds.length === codexHomes.length ? pool.accountIds : [];
  const activeAccount = await fetchCodexHomeAccountStatus(
    config,
    pool,
    activeIndex,
    codexHomes[activeIndex] || codexHomes[0],
    accountIds[activeIndex] || null
  );
  const poolAccounts =
    codexHomes.length <= 1
      ? [activeAccount]
      : await Promise.all(
          codexHomes.map((home, index) =>
            index === activeIndex
              ? Promise.resolve(activeAccount)
              : fetchCodexHomeAccountStatus(config, pool, index, home, accountIds[index] || null)
          )
        );
  return {
    ...activeAccount,
    poolAccounts,
    poolAggregate: aggregatePoolStatus(poolAccounts),
  };
};

const fetchProxyAccountStatus = async (config: ServiceConfig): Promise<Record<string, unknown>> => {
  if (!config.upstreamBaseUrl) {
    return { available: false, source: 'upstream', error: 'No upstream is configured.' };
  }
  const url = new URL('/status', config.upstreamBaseUrl);
  const headers = new Headers({ Accept: 'application/json' });
  if (config.upstreamAuthorization) {
    headers.set('Authorization', config.upstreamAuthorization);
  }
  try {
    const result = await fetchJsonWithTimeout(url, headers);
    return {
      available: result.ok,
      source: 'upstream',
      statusCode: result.status,
      normalized: normalizeAccountStatusPayload(result.payload),
      payload: sanitizeStatusPayload(result.payload),
    };
  } catch (error) {
    return {
      available: false,
      source: 'upstream',
      error: error instanceof Error ? error.message : String(error),
    };
  }
};

const handleStatusRequest = async (
  res: ServerResponse,
  config: ServiceConfig,
  runtimeState: RuntimeState,
  requestedPoolId: string | null
) => {
  const now = Date.now();
  pruneUsageEvents(runtimeState, now);
  const pool = resolveCodexPool(config, requestedPoolId);
  const codexHomes = config.backend === 'codex' ? pool.homes : [];
  const activeCodexHomeIndex =
    codexHomes.length > 0
      ? normalizeActiveCodexHomeIndexForPool(runtimeState, pool.poolId, codexHomes.length)
      : null;
  const unavailableCodexHomes = Array.from(runtimeState.codexHomeFailures.entries())
    .filter(([home, failure]) => codexHomes.includes(home) && failure.retryAfterMs > now)
    .map(([home, failure]) => ({
      index: codexHomes.indexOf(home),
      kind: failure.kind,
      status: failure.status ?? null,
      reason: failure.reason ?? null,
      retryAfter: new Date(failure.retryAfterMs).toISOString(),
    }));
  const grokHomesForStatus = resolveConfiguredGrokHomes(config);
  const grokAccounts = grokHomesForStatus.map(home => ({
    available: Boolean(resolveGrokAccessToken(config, home)),
    source: 'grok',
    kind: 'grok',
    accountId: resolveGrokAccountId(config, home),
    home,
  }));
  const account =
    config.backend === 'codex'
      ? await fetchCodexAccountStatus(config, runtimeState, pool)
      : await fetchProxyAccountStatus(config);

  json(res, 200, {
    ok: true,
    grok: {
      enabled: grokHomesForStatus.length > 0 || Boolean(config.grokApiKey?.trim()),
      homePoolSize: grokHomesForStatus.length,
      accounts: grokAccounts,
    },
    backend: config.backend ?? 'proxy',
    generatedAt: new Date(now).toISOString(),
    pool:
      config.backend === 'codex'
        ? {
            id: pool.poolId,
            requestedId: pool.requestedPoolId,
            fallbackApplied: pool.fallbackApplied,
            accountIds: [...grokAccounts.map(account => account.accountId), ...pool.accountIds],
            accountCount: grokAccounts.length + pool.homes.length,
            aggregate: recordValue(account)?.poolAggregate ?? null,
          }
        : undefined,
    account:
      grokAccounts.length > 0
        ? {
            ...account,
            poolAccounts: [
              ...grokAccounts,
              ...(((account as { poolAccounts?: unknown[] }).poolAccounts as unknown[]) || []),
            ],
          }
        : account,
    observedUsage: {
      source: 'in_memory_proxy_process',
      retentionMs: WEEK_MS,
      eventCount: runtimeState.usageEvents.length,
      hourly: aggregateUsageEvents(
        runtimeState,
        now,
        HOUR_MS,
        configuredPositiveNumber(config.hourlyTokenLimit)
      ),
      weekly: aggregateUsageEvents(
        runtimeState,
        now,
        WEEK_MS,
        configuredPositiveNumber(config.weeklyTokenLimit)
      ),
    },
    codex:
      config.backend === 'codex'
        ? {
            codexHomePoolSize: codexHomes.length,
            activeCodexHomeIndex,
            codexHomeSelectionStrategy: 'session_affinity',
            unavailableCodexHomes,
            codexRetryAfterQuotaRotation: config.codexRetryAfterQuotaRotation,
            codexDisableFastPriorityServiceTier: config.codexDisableFastPriorityServiceTier,
            codexHomeFailureCooldownMs: resolveCodexHomeFailureCooldownMs(config),
          }
        : undefined,
  });
};

const resolveManagedCodexAccessToken = async (
  config: ServiceConfig,
  runtimeState: RuntimeState,
  attemptMetrics: UpstreamAttemptMetrics,
  pool: CodexPoolResolution,
  affinityKey: string | null = null
): Promise<{ token: string; codexHome: string } | { error: string; quotaReason?: string }> => {
  const codexHomes = pool.homes;
  attemptMetrics.codexHomePoolSize = codexHomes.length;
  if (codexHomes.length === 0) {
    return { error: 'Codex auth token is unavailable for the model proxy.' };
  }

  let activeIndex = selectCodexHomeIndexForRequest(
    runtimeState,
    pool.poolId,
    codexHomes,
    affinityKey
  );
  let lastError = 'Codex auth token is unavailable for the model proxy.';
  let lastQuotaReason: string | undefined;

  for (let attempts = 0; attempts < codexHomes.length; attempts += 1) {
    const activeHome = codexHomes[activeIndex] || codexHomes[0];
    attemptMetrics.codexHomeAttempts += 1;
    attemptMetrics.codexHome = activeHome;

    const now = Date.now();
    const homeFailure = activeCodexHomeFailure(runtimeState, codexHomes, activeHome, now);
    if (homeFailure) {
      lastError = `Codex home ${activeHome} is temporarily unavailable until ${new Date(homeFailure.retryAfterMs).toISOString()}.`;
      if (homeFailure.kind === 'quota_exhausted') {
        lastQuotaReason = homeFailure.reason || homeFailure.kind;
      }
      if (attempts < codexHomes.length - 1) {
        activeIndex = advanceCodexHomeIndex(runtimeState, pool, activeIndex, homeFailure.kind, {
          codexHome: activeHome,
          retryAfter: new Date(homeFailure.retryAfterMs).toISOString(),
          status: homeFailure.status,
          reason: homeFailure.reason,
        });
        continue;
      }
      break;
    }
    if (homeFailure) {
      runtimeState.codexHomeFailures.delete(activeHome);
    }

    let accessToken = resolveCodexAccessToken(config, activeHome);
    if (codexAccessTokenExpiresSoon(accessToken)) {
      const refreshSucceeded = await refreshCodexAuthToken(config, activeHome);
      accessToken = resolveCodexAccessToken(config, activeHome);
      if (!refreshSucceeded || !accessToken || codexAccessTokenExpiresSoon(accessToken)) {
        lastError = `Codex auth token is unavailable for home ${activeHome}.`;
        markCodexHomeFailure(config, runtimeState, activeHome, 'auth_unusable');
        if (attempts < codexHomes.length - 1) {
          activeIndex = advanceCodexHomeIndex(runtimeState, pool, activeIndex, 'auth_unusable', {
            codexHome: activeHome,
          });
          continue;
        }
        break;
      }
    }
    if (accessToken) {
      setActiveCodexHomeIndexForPool(runtimeState, pool.poolId, activeIndex);
      return { token: accessToken, codexHome: activeHome };
    }

    lastError = `Codex auth token is unavailable for home ${activeHome}.`;
    markCodexHomeFailure(config, runtimeState, activeHome, 'auth_unusable');
    if (attempts < codexHomes.length - 1) {
      activeIndex = advanceCodexHomeIndex(runtimeState, pool, activeIndex, 'auth_unusable', {
        codexHome: activeHome,
      });
      continue;
    }
  }

  return { error: lastError, quotaReason: lastQuotaReason };
};

const handleCodexBackendProxyRequest = async (
  req: IncomingMessage,
  res: ServerResponse,
  body: Buffer,
  config: ServiceConfig,
  runtimeState: RuntimeState,
  responseMetrics: ResponseMetrics,
  attemptMetrics: UpstreamAttemptMetrics,
  pool: CodexPoolResolution,
  affinityKey: string | null,
  responsesContinuationContext: ResponsesContinuationContext | null = null,
  managedImage = false
) => {
  const upstreamUrl = resolveCodexBackendUrl(req.url, config);
  const retryableBody = (activeHome: string, ignorePriorState: boolean, routingHeaders?: Headers): string | null => {
    const requestBody = responsesContinuationContext
      ? rewriteResponsesContinuationForHome(
          responsesContinuationContext,
          config,
          runtimeState,
          activeHome,
          { ignorePriorState }
        )
      : body;
    if (requestBody.length === 0) return null;
    const raw = requestBody.toString('utf8');
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      // Match the native Codex and LiteLLM routes. Account selection alone
      // does not carry the thread's cache affinity to the upstream service.
      const key = parsed?.prompt_cache_key;
      if (routingHeaders && typeof key === 'string' && /^[A-Za-z0-9._:-]{1,256}$/.test(key)) {
        routingHeaders.set('session_id', key);
        attemptMetrics.codexSessionHeader = true;
      }
      if (
        parsed.model === 'gpt-6-astra' ||
        parsed.model === 'gpt-5.6' ||
        parsed.model === 'gpt-5.6-terra' ||
        parsed.model === 'gpt-5.6-luna'
      ) {
        return JSON.stringify({ ...parsed, model: 'gpt-6-sol' });
      }
    } catch {
      // Preserve non-JSON/native payloads byte-for-byte.
    }
    return raw;
  };
  const fetchCodexBackend = async (
    token: string,
    activeHome: string,
    ignorePriorState = false
  ): Promise<globalThis.Response> => {
    attemptMetrics.upstreamAttempts += 1;
    const headers = stripHopByHopHeaders(req.headers);
    applyManagedCodexAuthHeaders(headers, token);
    if (managedImage) headers.set('accept', 'text/event-stream');
    const hostedResponses =
      !config.localAccountScoped &&
      req.method === 'POST' &&
      upstreamUrl.origin === 'https://chatgpt.com' &&
      upstreamUrl.pathname === '/backend-api/codex/responses';
    const managedTurn = hostedResponses && !managedImage &&
      singleHeader(req.headers, 'x-aglit-signature-version') === TEAM_POOL_SIGNATURE_VERSION;
    if (managedTurn) {
      // Only the signed body supplies routing data. Never log the thread key.
      headers.delete('session_id');
      attemptMetrics.codexSessionHeader = false;
    }
    const requestBody = retryableBody(activeHome, ignorePriorState, managedTurn ? headers : undefined);
    const transport = hostedResponses
      ? { dispatcher: (await import('./codex-responses-dispatcher.js')).codexResponsesDispatcher }
      : {};
    return fetch(upstreamUrl, {
      ...transport,
      method: req.method,
      headers,
      body: req.method === 'GET' || req.method === 'HEAD' || !requestBody ? undefined : requestBody,
    });
  };

  const codexHomes = pool.homes;
  attemptMetrics.codexHomePoolSize = codexHomes.length;
  if (codexHomes.length === 0) {
    json(res, 502, {
      error: 'Bad Gateway',
      message: 'Codex auth token is unavailable for the model proxy.',
    });
    return;
  }

  const startIndex = selectCodexHomeIndexForRequest(
    runtimeState,
    pool.poolId,
    codexHomes,
    affinityKey
  );
  let activeIndex = startIndex;
  let upstream: globalThis.Response | null = null;
  let lastModelCompatibilityResponse: globalThis.Response | null = null;
  let lastQuotaFailureReason: string | null = null;
  let lastSkippedHomeReason: string | null = null;
  const skipToNextCodexHome = (
    reason: string,
    attempts: number,
    activeHome: string,
    rotateReason: CodexHomeFailureKind,
    details: Record<string, unknown> = {}
  ): boolean => {
    lastSkippedHomeReason = reason;
    upstream = null;
    if (attempts >= codexHomes.length - 1) {
      setActiveCodexHomeIndexForPool(runtimeState, pool.poolId, activeIndex);
      return false;
    }
    activeIndex = advanceCodexHomeIndex(runtimeState, pool, activeIndex, rotateReason, {
      codexHome: activeHome,
      affinityKey,
      ...details,
    });
    return true;
  };

  for (let attempts = 0; attempts < codexHomes.length; attempts += 1) {
    const activeHome = codexHomes[activeIndex] || codexHomes[0];
    attemptMetrics.codexHomeAttempts += 1;
    attemptMetrics.codexHome = activeHome;
    const now = Date.now();
    const homeFailure = activeCodexHomeFailure(runtimeState, codexHomes, activeHome, now);
    if (homeFailure) {
      const reason = `Codex home ${activeHome} is temporarily unavailable until ${new Date(homeFailure.retryAfterMs).toISOString()}.`;
      if (homeFailure.kind === 'quota_exhausted') {
        lastQuotaFailureReason = homeFailure.reason || homeFailure.kind;
      }
      console.warn('[ModelProxy] Skipping temporarily unavailable Codex home', {
        codexHome: activeHome,
        kind: homeFailure.kind,
        retryAfter: new Date(homeFailure.retryAfterMs).toISOString(),
        status: homeFailure.status,
        reason: homeFailure.reason,
      });
      if (skipToNextCodexHome(reason, attempts, activeHome, homeFailure.kind)) continue;
      break;
    }
    if (homeFailure) {
      runtimeState.codexHomeFailures.delete(activeHome);
    }

    let accessToken = resolveCodexAccessToken(config, activeHome);
    if (codexAccessTokenExpiresSoon(accessToken)) {
      const refreshSucceeded = await refreshCodexAuthToken(config, activeHome);
      accessToken = resolveCodexAccessToken(config, activeHome);
      if (!refreshSucceeded || !accessToken || codexAccessTokenExpiresSoon(accessToken)) {
        const reason = `Codex auth token is unavailable for home ${activeHome}.`;
        markCodexHomeFailure(config, runtimeState, activeHome, 'auth_unusable');
        if (skipToNextCodexHome(reason, attempts, activeHome, 'auth_unusable')) {
          continue;
        }
        break;
      }
    }
    if (!accessToken) {
      lastSkippedHomeReason = `Codex auth token is unavailable for home ${activeHome}.`;
      markCodexHomeFailure(config, runtimeState, activeHome, 'auth_unusable');
      console.warn('[ModelProxy] Skipping Codex home without usable auth token', {
        codexHome: activeHome,
      });
      if (skipToNextCodexHome(lastSkippedHomeReason, attempts, activeHome, 'auth_unusable')) {
        continue;
      }
      break;
    }

    try {
      upstream = await fetchCodexBackend(accessToken, activeHome);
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
      attemptMetrics.retriedAfter401 = true;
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
            accessToken = refreshedAccessToken;
            upstream = await fetchCodexBackend(refreshedAccessToken, activeHome);
          } catch (error) {
            json(res, 502, {
              error: 'Bad Gateway',
              message: error instanceof Error ? error.message : 'Codex backend retry failed.',
            });
            return;
          }
        }
      }
      if (upstream.status === 401) {
        const reason = `Codex auth token invalid or revoked for home ${activeHome}; trying next account.`;
        markCodexHomeFailure(config, runtimeState, activeHome, 'auth_unusable', {
          status: upstream.status,
          ...errorSummary,
        });
        if (
          skipToNextCodexHome(reason, attempts, activeHome, 'auth_unusable', {
            status: upstream.status,
            ...errorSummary,
          })
        ) {
          continue;
        }
        break;
      }
    }

    if (
      (upstream.status === 400 || upstream.status === 404) &&
      responsesContinuationContext?.rewrite.applied
    ) {
      console.warn('[ModelProxy] Stateful continuation rejected; retrying full transcript', {
        codexHome: activeHome,
        status: upstream.status,
        previousResponseIdPrefix: responsesContinuationContext.rewrite.previousResponseIdPrefix,
      });
      try {
        upstream = await fetchCodexBackend(accessToken, activeHome, true);
      } catch (error) {
        json(res, 502, {
          error: 'Bad Gateway',
          message: error instanceof Error ? error.message : 'Codex continuation fallback failed.',
        });
        return;
      }
    }

    if (upstream.status < 400) {
      setActiveCodexHomeIndexForPool(runtimeState, pool.poolId, activeIndex);
      clearCodexHomeFailure(runtimeState, activeHome);
      codexLoad(runtimeState, pool.poolId).accepted(affinityKey, activeHome, Date.now());
      stickHomeAssignment(runtimeState, pool.poolId, affinityKey, activeIndex, codexHomes);
      stickProviderAssignment(runtimeState, affinityKey, 'codex');
      attemptMetrics.fallbackProvider = attemptMetrics.fallbackProvider || 'codex';
      res.setHeader('x-aglit-routed-provider', 'codex');
      break;
    }
    const upstreamErrorBody = await upstream
      .clone()
      .text()
      .catch(() => '');
    if (isCodexProtocolFailure(upstream.status, upstreamErrorBody, upstream.statusText)) {
      console.warn('[ModelProxy] Codex protocol rejected the request', {
        codexHome: activeHome,
        status: upstream.status,
        ...summarizeErrorBody(upstreamErrorBody),
      });
      break;
    }
    const authFailureSignal = parseAuthFailureSignal(
      upstream.status,
      upstreamErrorBody,
      upstream.statusText
    );
    if (authFailureSignal.shouldRotate) {
      const reason = `Codex auth failure for home ${activeHome}; trying next account.`;
      markCodexHomeFailure(config, runtimeState, activeHome, 'auth_unusable', {
        status: upstream.status,
        reason: authFailureSignal.reason ?? 'auth_failure',
        ...summarizeErrorBody(upstreamErrorBody),
      });
      if (
        skipToNextCodexHome(reason, attempts, activeHome, 'auth_unusable', {
          status: upstream.status,
          reason: authFailureSignal.reason ?? 'auth_failure',
        })
      ) {
        continue;
      }
      break;
    }
    const compatibilitySignal = parseCodexModelCompatibilityFailureSignal(
      upstream.status,
      upstreamErrorBody,
      upstream.statusText
    );
    if (compatibilitySignal.shouldRotate) {
      // Preserve the real compatibility response if every configured account rejects the model.
      lastModelCompatibilityResponse = upstream.clone();
      const reason = `Codex home ${activeHome} does not support the requested model on this account.`;
      console.warn('[ModelProxy] Rotating Codex home after model compatibility failure', {
        codexHome: activeHome,
        status: upstream.status,
        reason: compatibilitySignal.reason,
      });
      if (
        skipToNextCodexHome(reason, attempts, activeHome, 'auth_unusable', {
          status: upstream.status,
          reason: compatibilitySignal.reason,
        })
      ) {
        continue;
      }
      break;
    }
    const quotaSignal = parseQuotaFailureSignal(
      upstream.status,
      upstreamErrorBody,
      upstream.statusText
    );
    if (!quotaSignal.shouldRotate) {
      setActiveCodexHomeIndexForPool(runtimeState, pool.poolId, activeIndex);
      clearCodexHomeFailure(runtimeState, activeHome);
      break;
    }

    lastQuotaFailureReason = quotaSignal.reason;
    attemptMetrics.rotatedAfterQuota = true;
    markCodexHomeFailure(
      config,
      runtimeState,
      activeHome,
      'quota_exhausted',
      {
        status: upstream.status,
        reason: quotaSignal.reason ?? undefined,
      },
      upstream.headers.get('retry-after')
    );
    if (!config.codexRetryAfterQuotaRotation) {
      rotateActiveCodexHome(
        config,
        runtimeState,
        'quota_exhausted',
        {
          codexHome: activeHome,
          status: upstream.status,
          quotaReason: quotaSignal.reason,
          retryDeferredToNextRequest: true,
          affinityKey,
        },
        pool
      );
      break;
    }
    if (attempts >= codexHomes.length - 1) {
      setActiveCodexHomeIndexForPool(runtimeState, pool.poolId, activeIndex);
      upstream = null;
      break;
    }
    activeIndex = advanceCodexHomeIndex(runtimeState, pool, activeIndex, 'quota_exhausted', {
      codexHome: activeHome,
      status: upstream.status,
      quotaReason: quotaSignal.reason,
      affinityKey,
    });
    upstream = null;
  }

  if (!upstream && lastModelCompatibilityResponse) {
    upstream = lastModelCompatibilityResponse;
  }

  if (!upstream) {
    const status = lastQuotaFailureReason ? 429 : 502;
    json(res, status, {
      error: lastQuotaFailureReason ? 'Too Many Requests' : 'Bad Gateway',
      message: lastQuotaFailureReason
        ? `All configured Codex homes appear quota exhausted or rate-limited (${lastQuotaFailureReason}).`
        : lastSkippedHomeReason || 'No usable Codex home remained after rotation attempts.',
    });
    return;
  }

  if (req.method === 'GET' && req.url?.split('?')[0] === '/v1/models' && upstream.ok) {
    const catalog = recordValue(await upstream.json());
    if (!Array.isArray(catalog?.models)) {
      json(res, 502, { error: 'Native model catalog unavailable.' });
      return;
    }
    const ids = catalog.models.map((item: Record<string, unknown>) => item?.slug || item?.id || item?.model)
      .filter((id: unknown): id is string => typeof id === 'string' && id.length > 0);
    json(res, 200, { object: 'list', data: ids.map((id: string) => ({ id, object: 'model', owned_by: 'openai' })) });
    return;
  }
  if (managedImage && upstream.ok) {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    if (res.destroyed) cancel();
    res.once('close', cancel);
    try {
      const result = await collectManagedImage(upstream,
        AbortSignal.any([controller.signal, AbortSignal.timeout(300_000)]));
      recordUsageFromPayload(responseMetrics, result);
      responseMetrics.responseCompleted = true;
      responseMetrics.responseTerminal = true;
      if (!res.destroyed) json(res, 200, result);
    } catch (error) {
      responseMetrics.responseError = {
        code: error instanceof ImageStreamFailure ? error.code :
          controller.signal.aborted ? 'image_client_closed' :
          error instanceof Error && error.name === 'TimeoutError' ? 'image_timeout' : 'image_transport_error',
        message: 'Managed image stream failed',
      };
      // The provider may already have charged for this operation. Avoid a gateway retry.
      if (!res.destroyed && !res.headersSent) json(res, 422, { error: 'incomplete_image_response' });
    } finally { res.off('close', cancel); }
    return;
  }
  await pipeUpstreamResponse(req, res, upstream, responseMetrics);
};

const handleNativeCodexBackendRelayRequest = async (
  req: IncomingMessage,
  res: ServerResponse,
  body: Buffer,
  config: ServiceConfig,
  runtimeState: RuntimeState,
  responseMetrics: ResponseMetrics,
  attemptMetrics: UpstreamAttemptMetrics,
  pool: CodexPoolResolution,
  affinityKey: string | null,
  responsesContinuationContext: ResponsesContinuationContext | null = null
) => {
  const upstreamUrl = resolveNativeCodexBackendUrl(req.url, config);
  let auth = await resolveManagedCodexAccessToken(
    config,
    runtimeState,
    attemptMetrics,
    pool,
    affinityKey
  );
  if ('error' in auth) {
    json(res, auth.quotaReason ? 429 : 502, {
      error: auth.quotaReason ? 'Quota Exceeded' : 'Bad Gateway',
      message: auth.error,
      quotaReason: auth.quotaReason,
    });
    return;
  }

  const fetchNativeCodexBackend = async (
    token: string,
    activeHome: string,
    ignorePriorState = false
  ): Promise<globalThis.Response> => {
    attemptMetrics.upstreamAttempts += 1;
    const headers = stripHopByHopHeaders(req.headers);
    applyManagedCodexAuthHeaders(headers, token);
    const requestBody = responsesContinuationContext
      ? rewriteResponsesContinuationForHome(
          responsesContinuationContext,
          config,
          runtimeState,
          activeHome,
          { ignorePriorState }
        )
      : body;
    return fetch(upstreamUrl, {
      method: req.method,
      headers,
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : new Uint8Array(requestBody),
    });
  };

  let upstream: globalThis.Response | null = null;
  for (let attempts = 0; attempts < pool.homes.length; attempts += 1) {
    if (attempts > 0) {
      const retriedAuth = await resolveManagedCodexAccessToken(
        config,
        runtimeState,
        attemptMetrics,
        pool,
        affinityKey
      );
      if ('error' in retriedAuth) {
        json(res, retriedAuth.quotaReason ? 429 : 502, {
          error: retriedAuth.quotaReason ? 'Quota Exceeded' : 'Bad Gateway',
          message: retriedAuth.error,
          quotaReason: retriedAuth.quotaReason,
        });
        return;
      }
      auth = retriedAuth;
    }

    let activeToken = auth.token;
    try {
      upstream = await fetchNativeCodexBackend(activeToken, auth.codexHome);
    } catch (error) {
      console.warn('[ModelProxy] Native Codex network request failed; retrying once', {
        codexHome: auth.codexHome,
        message: error instanceof Error ? error.message : String(error),
      });
      try {
        upstream = await fetchNativeCodexBackend(activeToken, auth.codexHome);
      } catch (retryError) {
        json(res, 502, {
          error: 'Bad Gateway',
          message:
            retryError instanceof Error
              ? retryError.message
              : 'Native Codex backend relay failed after retry.',
        });
        return;
      }
    }

    if (upstream.status === 401) {
      attemptMetrics.retriedAfter401 = true;
      const authFailureBody = await upstream
        .clone()
        .text()
        .catch(() => '');
      const errorSummary = summarizeErrorBody(authFailureBody);
      console.warn(
        '[ModelProxy] Native Codex backend rejected access token; refreshing and retrying',
        {
          codexHome: auth.codexHome,
          status: upstream.status,
          ...errorSummary,
        }
      );
      if (await refreshCodexAuthToken(config, auth.codexHome)) {
        const refreshedToken = resolveCodexAccessToken(config, auth.codexHome);
        if (refreshedToken) {
          try {
            activeToken = refreshedToken;
            upstream = await fetchNativeCodexBackend(activeToken, auth.codexHome);
          } catch (error) {
            json(res, 502, {
              error: 'Bad Gateway',
              message:
                error instanceof Error ? error.message : 'Native Codex backend retry failed.',
            });
            return;
          }
        }
      }
      if (upstream.status === 401) {
        markCodexHomeFailure(config, runtimeState, auth.codexHome, 'auth_unusable', {
          status: upstream.status,
          ...errorSummary,
        });
        if (attempts < pool.homes.length - 1) {
          rotateActiveCodexHome(
            config,
            runtimeState,
            'auth_unusable',
            { codexHome: auth.codexHome, status: upstream.status, affinityKey, ...errorSummary },
            pool
          );
          continue;
        }
        break;
      }
    }

    if (
      (upstream.status === 400 || upstream.status === 404) &&
      responsesContinuationContext?.rewrite.applied
    ) {
      console.warn('[ModelProxy] Stateful continuation rejected; retrying full transcript', {
        codexHome: auth.codexHome,
        status: upstream.status,
        previousResponseIdPrefix: responsesContinuationContext.rewrite.previousResponseIdPrefix,
      });
      try {
        upstream = await fetchNativeCodexBackend(activeToken, auth.codexHome, true);
      } catch (error) {
        json(res, 502, {
          error: 'Bad Gateway',
          message:
            error instanceof Error ? error.message : 'Native Codex continuation fallback failed.',
        });
        return;
      }
    }

    if (upstream.status < 400) {
      clearCodexHomeFailure(runtimeState, auth.codexHome);
      codexLoad(runtimeState, pool.poolId).accepted(affinityKey, auth.codexHome, Date.now());
      const successIndex = pool.homes.indexOf(auth.codexHome);
      stickHomeAssignment(
        runtimeState,
        pool.poolId,
        affinityKey,
        successIndex >= 0 ? successIndex : 0, pool.homes
      );
      stickProviderAssignment(runtimeState, affinityKey, 'codex');
      attemptMetrics.fallbackProvider = attemptMetrics.fallbackProvider || 'codex';
      res.setHeader('x-aglit-routed-provider', 'codex');
      break;
    }

    const upstreamErrorBody = await upstream
      .clone()
      .text()
      .catch(() => '');
    if (isCodexProtocolFailure(upstream.status, upstreamErrorBody, upstream.statusText)) {
      console.warn('[ModelProxy] Native Codex protocol rejected the request', {
        codexHome: auth.codexHome,
        status: upstream.status,
        ...summarizeErrorBody(upstreamErrorBody),
      });
      break;
    }
    const authFailureSignal = parseAuthFailureSignal(
      upstream.status,
      upstreamErrorBody,
      upstream.statusText
    );
    if (authFailureSignal.shouldRotate) {
      markCodexHomeFailure(config, runtimeState, auth.codexHome, 'auth_unusable', {
        status: upstream.status,
        reason: authFailureSignal.reason ?? 'auth_failure',
        ...summarizeErrorBody(upstreamErrorBody),
      });
      if (attempts < pool.homes.length - 1) {
        rotateActiveCodexHome(
          config,
          runtimeState,
          'auth_unusable',
          {
            codexHome: auth.codexHome,
            status: upstream.status,
            reason: authFailureSignal.reason ?? 'auth_failure',
            affinityKey,
          },
          pool
        );
        continue;
      }
      break;
    }

    const quotaSignal = parseQuotaFailureSignal(
      upstream.status,
      upstreamErrorBody,
      upstream.statusText
    );
    if (!quotaSignal.shouldRotate) {
      break;
    }
    attemptMetrics.rotatedAfterQuota = true;
    markCodexHomeFailure(
      config,
      runtimeState,
      auth.codexHome,
      'quota_exhausted',
      { status: upstream.status, reason: quotaSignal.reason ?? undefined },
      upstream.headers.get('retry-after')
    );
    if (!config.codexRetryAfterQuotaRotation) {
      rotateActiveCodexHome(
        config,
        runtimeState,
        'quota_exhausted',
        {
          codexHome: auth.codexHome,
          status: upstream.status,
          quotaReason: quotaSignal.reason,
          retryDeferredToNextRequest: true,
          affinityKey,
        },
        pool
      );
      break;
    }
    if (attempts >= pool.homes.length - 1) {
      break;
    }
    rotateActiveCodexHome(
      config,
      runtimeState,
      'quota_exhausted',
      {
        codexHome: auth.codexHome,
        status: upstream.status,
        quotaReason: quotaSignal.reason,
        affinityKey,
      },
      pool
    );
  }

  if (!upstream) {
    json(res, 502, {
      error: 'Bad Gateway',
      message: 'No upstream response available for Native Codex backend request.',
    });
    return;
  }

  if (req.method === 'GET' && upstream.ok && upstreamUrl.pathname === '/backend-api/codex/models') {
    const responseText = await upstream.text().catch(() => '');
    const responseBody = Buffer.from(responseText, 'utf8');
    res.statusCode = upstream.status;
    copyHeaders(upstream.headers, res);
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('content-length', String(responseBody.length));
    recordResponseChunk(responseMetrics, responseBody);
    finalizeResponseMetrics(responseMetrics);
    res.end(responseBody);
    return;
  }

  await pipeUpstreamResponse(req, res, upstream, responseMetrics);
};

const handleNativeCodexBackendUpgrade = async (
  req: IncomingMessage,
  socket: import('node:stream').Duplex,
  head: Buffer,
  initialConfig: ServiceConfig,
  runtimeState: RuntimeState
) => {
  let config = initialConfig;
  const requestUrl = new URL(req.url || '/', 'http://model-proxy.local');
  const isResponsesWebSocket = isCodexResponsesWebSocketRelayPath(requestUrl.pathname);
  if (
    config.backend !== 'codex' ||
    (!isNativeCodexRelayPath(requestUrl.pathname) && !isResponsesWebSocket)
  ) {
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    socket.end();
    return;
  }

  if (!config.allowUnsignedRequests) {
    const verification = verifyDispatch(req, Buffer.alloc(0), config);
    if (!verification.ok) {
      socket.write(`HTTP/1.1 ${verification.status} Unauthorized\r\n\r\n${verification.message}`);
      socket.end();
      return;
    }
  }

  const requestedModelAccountPoolId =
    singleHeader(req.headers, 'x-aglit-model-account-pool-id') ??
    stringField(requestUrl.searchParams.get('poolId'));
  if (requestedModelAccountPoolId?.startsWith('local:')) {
    const scopedConfig =
      !config.allowUnsignedRequests &&
      singleHeader(req.headers, 'x-aglit-signature-version') === 'v2'
        ? resolveLocalAccountConfig(
            config,
            singleHeader(req.headers, 'x-aglit-authenticated-user-id') || '',
            requestedModelAccountPoolId
          )
        : null;
    if (!scopedConfig) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.end();
      return;
    }
    config = scopedConfig;
  }
  const pool = resolveCodexPool(
    config,
    config === initialConfig ? requestedModelAccountPoolId : 'default'
  );
  const attemptMetrics = createUpstreamAttemptMetrics();
  const auth = await resolveManagedCodexAccessToken(config, runtimeState, attemptMetrics, pool);
  if ('error' in auth) {
    socket.write(`HTTP/1.1 ${auth.quotaReason ? 429 : 502} Bad Gateway\r\n\r\n${auth.error}`);
    socket.end();
    return;
  }

  const upstreamUrl = isResponsesWebSocket
    ? resolveCodexResponsesWebSocketUrl(requestUrl)
    : new URL(req.url || '/', CODEX_CHATGPT_BASE_URL);
  const headers = stripSignedProxyHeadersForUpgrade(req.headers);
  applyManagedCodexAuthHeaderRecord(headers, auth.token);
  headers.Host = upstreamUrl.host;

  const upstreamReq = https.request({
    protocol: upstreamUrl.protocol,
    hostname: upstreamUrl.hostname,
    port: upstreamUrl.port || 443,
    method: req.method || 'GET',
    path: `${upstreamUrl.pathname}${upstreamUrl.search}`,
    headers,
  });

  upstreamReq.on('upgrade', (upstreamRes, upstreamSocket, upstreamHead) => {
    socket.write(
      `HTTP/${upstreamRes.httpVersion} ${upstreamRes.statusCode} ${upstreamRes.statusMessage}\r\n`
    );
    for (const [key, value] of Object.entries(upstreamRes.headers)) {
      if (Array.isArray(value)) {
        for (const entry of value) socket.write(`${key}: ${entry}\r\n`);
      } else if (value !== undefined) {
        socket.write(`${key}: ${value}\r\n`);
      }
    }
    socket.write('\r\n');
    if (upstreamHead?.length) socket.write(upstreamHead);
    if (head?.length) upstreamSocket.write(head);
    upstreamSocket.pipe(socket);
    socket.pipe(upstreamSocket);
    clearCodexHomeFailure(runtimeState, auth.codexHome);
  });

  upstreamReq.on('response', upstreamRes => {
    if (upstreamRes.statusCode === 401) {
      void refreshCodexAuthToken(config, auth.codexHome);
    }
    const chunks: Buffer[] = [];
    upstreamRes.on('data', chunk => {
      if (chunks.reduce((total, entry) => total + entry.length, 0) < 4096) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
    });
    upstreamRes.on('end', () => {
      const bodySample = Buffer.concat(chunks).toString('utf8').slice(0, 4096);
      console.warn('[ModelProxy] Native Codex websocket upgrade returned non-upgrade response', {
        codexHome: auth.codexHome,
        status: upstreamRes.statusCode,
        statusMessage: upstreamRes.statusMessage,
        path: `${upstreamUrl.pathname}${upstreamUrl.search}`,
        bodySample,
      });
    });
    socket.write(
      `HTTP/${upstreamRes.httpVersion} ${upstreamRes.statusCode || 502} ${upstreamRes.statusMessage || 'Bad Gateway'}\r\n\r\n`
    );
    upstreamRes.resume();
    socket.end();
  });

  upstreamReq.on('error', error => {
    socket.write(
      `HTTP/1.1 502 Bad Gateway\r\nContent-Type: text/plain\r\n\r\n${error instanceof Error ? error.message : String(error)}`
    );
    socket.end();
  });

  upstreamReq.end();
};


export const GROK_PROXY_MODEL_IDS = ['grok-4.6', 'grok-4.5'] as const;
const DEFAULT_GROK_API_BASE_URL = 'https://api.x.ai/v1';
const DEFAULT_GROK_OAUTH_TOKEN_URL = 'https://auth.x.ai/oauth2/token';
const DEFAULT_GROK_OAUTH_CLIENT_ID = 'b1a00492-073a-47ea-816f-4c329264a828';

export const isGrokRequestedModel = (model: string | null | undefined): boolean => {
  if (typeof model !== 'string') {
    return false;
  }
  return model.trim().toLowerCase().startsWith('grok-');
};

export const shouldRotateGrokHomeOnUpstreamStatus = (status: number): boolean =>
  status === 401 ||
  status === 403 ||
  status === 429 ||
  status === 502 ||
  status === 503 ||
  status === 504;

export const resolveGrokUpstreamUrl = (
  pathname: string,
  search: string,
  grokApiBaseUrl: string
): string => {
  const relative = rewriteGrokProxyPath(pathname).replace(/^\//, '');
  const base = `${grokApiBaseUrl.replace(/\/+$/, '')}/`;
  return new URL(`${relative}${search || ''}`, base).toString();
};

export const rewriteGrokProxyPath = (pathname: string): string => {
  const normalized = pathname.trim() || '/';
  if (
    normalized === '/backend-api/codex/chat/completions' ||
    normalized === '/api/codex/chat/completions' ||
    normalized === '/codex/chat/completions' ||
    normalized === '/v1/chat/completions' ||
    normalized === '/chat/completions'
  ) {
    return '/chat/completions';
  }
  if (
    normalized === '/backend-api/codex/responses' ||
    normalized === '/api/codex/responses' ||
    normalized === '/codex/responses' ||
    normalized === '/v1/responses' ||
    normalized === '/responses'
  ) {
    return '/responses';
  }
  return normalized;
};

export const isGrokProxyPostPath = (pathname: string): boolean => {
  const rewritten = rewriteGrokProxyPath(pathname);
  return rewritten === '/chat/completions' || rewritten === '/responses';
};

const handleCodexModelsRequest = (res: ServerResponse, config?: ServiceConfig) => {
  const grokEnabled =
    Boolean(config?.grokApiKey?.trim()) ||
    resolveConfiguredGrokHomes(config || ({} as ServiceConfig)).length > 0;
  const grokModels = grokEnabled
    ? GROK_PROXY_MODEL_IDS.map(id => ({
        id,
        object: 'model',
        created: 0,
        owned_by: 'xai',
      }))
    : [];
  const modelIds = config?.localAccountScoped
    ? resolveConfiguredCodexHomes(config).length > 0
      ? config.localCodexModels || DEFAULT_LOCAL_CODEX_MODELS
      : []
    : [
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
    data: [
      ...grokModels,
      ...modelIds.map(id => ({
        id,
        object: 'model',
        created: 0,
        owned_by: 'openai',
      })),
    ],
  });
};

const nativeBrowserAuthIdentity = (token: string | null): string | null => {
  const payload = token ? decodeJwtPayload(token) : null;
  const claims = recordValue(payload?.['https://api.openai.com/auth']);
  const subject = stringField(claims?.chatgpt_user_id) || stringField(payload?.sub);
  if (!subject) return null;
  return nativeBrowserStateKey([subject, resolveChatGptAccountId(token) || '']);
};

const handleNativeBrowserRelay = async (
  req: IncomingMessage, res: ServerResponse, config: ServiceConfig
) => {
  const startedAt = Date.now();
  const url = new URL(req.url || '/', 'https://model-proxy.invalid');
  // Never log the page URL, policy body, identity body, or credential material.
  res.once('finish', () => console.log(JSON.stringify({
    event: 'native_browser_policy_relay',
    endpoint: [NATIVE_BROWSER_IDENTITY_PATH, NATIVE_BROWSER_SITE_STATUS_PATH].includes(url.pathname)
      ? url.pathname : 'unsupported',
    statusCode: res.statusCode, durationMs: Date.now() - startedAt,
  })));
  if (!validateNativeBrowserRequest(req.method || '', url) ||
      (req.headers['content-length'] && req.headers['content-length'] !== '0') || req.headers['transfer-encoding']) {
    json(res, 400, { error: 'Unsupported native browser input.' });
    return;
  }
  const scope: NativeBrowserScope = {
    deviceId: singleHeader(req.headers, 'x-aglit-device-id') || '',
    ownerId: singleHeader(req.headers, 'x-aglit-authenticated-user-id') || '',
    poolId: singleHeader(req.headers, 'x-aglit-model-account-pool-id') || '',
    sessionId: singleHeader(req.headers, 'x-aglit-session-id') || '',
  };
  const timestamp = singleHeader(req.headers, 'x-aglit-request-timestamp') || '';
  const nonce = singleHeader(req.headers, 'x-aglit-request-nonce') || '';
  const workerId = singleHeader(req.headers, 'x-aglit-worker-id') || '';
  const signature = singleHeader(req.headers, 'x-aglit-request-signature') || '';
  const bodySha256 = bodySha256Hex(Buffer.alloc(0));
  const canonical = buildNativeBrowserDispatch({
    ...scope, method: req.method!, path: req.url!, timestamp, nonce, workerId, bodySha256,
  });
  // Exact purpose version only: ordinary inference signatures do not bind scope.
  if (!validNativeBrowserScope(scope) ||
      singleHeader(req.headers, 'x-aglit-signature-version') !== NATIVE_BROWSER_SIGNATURE_VERSION ||
      singleHeader(req.headers, 'x-aglit-signature-algorithm') !== 'RSA-SHA256' ||
      singleHeader(req.headers, 'x-aglit-signed-path') !== req.url ||
      singleHeader(req.headers, 'x-aglit-body-sha256') !== bodySha256 ||
      !Number.isFinite(Date.parse(timestamp)) || Math.abs(Date.now() - Date.parse(timestamp)) > 300_000 ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(nonce) ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(workerId) ||
      !verifyRsaSha256(trustedWorkerPublicKey(config), canonical, normalizeDispatchSignature(signature))) {
    json(res, 401, { error: 'Verified native browser dispatch required.' });
    return;
  }
  const stateDir = config.nativeBrowserStateDir || join(homedir(), '.aglit-model-proxy', 'native-browser');
  try {
    if (!claimNativeBrowserNonce(stateDir, workerId, nonce)) {
      json(res, 409, { error: 'Native browser dispatch was already consumed.' });
      return;
    }
  } catch {
    json(res, 503, { error: 'Native browser replay protection is unavailable.' });
    return;
  }
  if (config.backend !== 'codex') {
    json(res, 503, { error: 'Native browser account service is unavailable.' });
    return;
  }
  // Customer-local accounts require their independent signer and revocable grant.
  const scopedConfig = config;
  if (!scopedConfig) {
    json(res, 403, { error: 'Native browser owner account scope is unavailable.' });
    return;
  }
  // Inference's fallback-to-default behavior must never broaden browser scope.
  const poolId = scope.poolId;
  const accountHomes = resolveConfiguredCodexAccountHomes(scopedConfig);
  const configuredMembers = scopedConfig.codexAccountPools?.[poolId];
  const accountIds = configuredMembers === undefined && poolId === 'default'
    ? resolveConfiguredCodexHomes(scopedConfig).map(home => resolveCodexHomeAccountId(scopedConfig, home))
    : Array.isArray(configuredMembers) ? configuredMembers.map(normalizeAccountId) : [];
  const homes = [...new Set(accountIds.map(id => accountHomes[id]).filter((home): home is string => Boolean(home)))];
  if (!homes.length) {
    json(res, 403, { error: 'Native browser account pool is unavailable.' });
    return;
  }
  const key = nativeBrowserStateKey([scope.deviceId, scope.ownerId, scope.poolId, scope.sessionId]);
  let pin: NativeBrowserAccountPin;
  try {
    pin = pinNativeBrowserAccount(stateDir, key, nativeBrowserContextDeadline(scope.sessionId)!, () => {
      // Deterministic initial selection ignores inference quota/cooldown state.
      const choices = homes.map(codexHome => ({
        codexHome, accountId: resolveCodexHomeAccountId(scopedConfig, codexHome),
      })).sort((a, b) => nativeBrowserStateKey([key, a.accountId]).localeCompare(nativeBrowserStateKey([key, b.accountId])));
      const selected = choices[0];
      const authIdentity = nativeBrowserAuthIdentity(resolveCodexAccessToken(scopedConfig, selected.codexHome));
      if (!authIdentity) throw new Error('Native browser account requires ChatGPT authentication.');
      return { ...selected, authIdentity };
    });
  } catch {
    json(res, 503, { error: 'Native browser account binding is unavailable.' });
    return;
  }
  if (!homes.includes(pin.codexHome) ||
      resolveCodexHomeAccountId(scopedConfig, pin.codexHome) !== pin.accountId) {
    json(res, 403, { error: 'The bound native browser account is no longer available.' });
    return;
  }
  let token = resolveCodexAccessToken(scopedConfig, pin.codexHome);
  if (nativeBrowserAuthIdentity(token) !== pin.authIdentity) {
    json(res, 403, { error: 'The bound native browser identity is no longer available.' });
    return;
  }
  if (codexAccessTokenExpiresSoon(token)) {
    await refreshCodexAuthToken({
      ...scopedConfig, codexRefreshProbeEnabled: false,
      codexRefreshTimeoutMs: Math.min(scopedConfig.codexRefreshTimeoutMs ?? 5000, 5000),
    }, pin.codexHome);
    token = resolveCodexAccessToken(scopedConfig, pin.codexHome);
  }
  if (!token || resolveCodexHomeAccountId(scopedConfig, pin.codexHome) !== pin.accountId ||
      nativeBrowserAuthIdentity(token) !== pin.authIdentity) {
    json(res, 503, { error: 'The bound native browser account needs authentication.' });
    return;
  }
  const controller = new AbortController();
  const onClose = () => controller.abort();
  res.once('close', onClose);
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const headers = new Headers({ Accept: 'application/json', 'Accept-Encoding': 'identity' });
    applyManagedCodexAuthHeaders(headers, token);
    const upstream = await fetch(new URL(`${url.pathname}${url.search}`, CODEX_CHATGPT_BASE_URL), {
      method: 'GET', headers, redirect: 'manual', signal: controller.signal,
    });
    const chunks: Uint8Array[] = [];
    let size = 0;
    if (upstream.body) {
      const reader = upstream.body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 1_048_576) throw new Error('Native browser response is too large.');
          chunks.push(value);
        }
      } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
    }
    const responseBody = Buffer.concat(chunks);
    if (upstream.ok && url.pathname === NATIVE_BROWSER_IDENTITY_PATH) {
      const claims = recordValue(decodeJwtPayload(token)?.['https://api.openai.com/auth']);
      const expectedId = stringField(claims?.chatgpt_user_id);
      if (expectedId) {
        let identity: { object?: unknown; id?: unknown } | null = null;
        try { identity = JSON.parse(responseBody.toString('utf8')); } catch {}
        if (identity?.object !== 'user' || identity.id !== expectedId) {
          json(res, 502, { error: 'Native browser identity did not match the bound account.' });
          return;
        }
      }
    }
    // Preserve upstream policy/status, including 401/403/429. Never retry another account.
    copyHeaders(upstream.headers, res);
    res.removeHeader('set-cookie');
    res.removeHeader('authorization');
    res.removeHeader('proxy-authorization');
    res.setHeader('Cache-Control', 'no-store');
    res.statusCode = upstream.status;
    res.removeHeader('content-length');
    res.removeHeader('content-encoding');
    if (!res.destroyed) res.end([204, 205, 304].includes(upstream.status) ? undefined : responseBody);
  } catch {
    if (!res.headersSent && !res.destroyed) json(res, 502, { error: 'Native browser policy service is unavailable.' });
    else if (!res.destroyed) res.destroy();
  } finally {
    clearTimeout(timer);
    res.off('close', onClose);
    controller.abort();
  }
};

const handleProxyRequest = async (
  req: IncomingMessage,
  res: ServerResponse,
  initialConfig: ServiceConfig,
  runtimeState: RuntimeState
) => {
  let config = initialConfig;
  const requestStartedAt = Date.now();
  const requestUrl = new URL(req.url || '/', 'http://model-proxy.local');
  const requestPathname = requestUrl.pathname;
  if (isNativeBrowserNamespace(requestPathname)) {
    await handleNativeBrowserRelay(req, res, config);
    return;
  }
  const dispatchId = singleHeader(req.headers, 'x-aglit-dispatch-id');
  const authenticatedUserEmail = singleHeader(req.headers, 'x-aglit-authenticated-user-email');
  const authenticatedUserId = singleHeader(req.headers, 'x-aglit-authenticated-user-id');
  const companyId = singleHeader(req.headers, 'x-aglit-company-id');
  const companyTier = singleHeader(req.headers, 'x-aglit-company-tier');
  const deviceId = singleHeader(req.headers, 'x-aglit-device-id');
  const deviceHost = singleHeader(req.headers, 'x-aglit-device-host');
  const workspaceId = singleHeader(req.headers, 'x-aglit-workspace-id');
  const sessionId = singleHeader(req.headers, 'x-aglit-session-id');
  const requestedModelAccountPoolId =
    singleHeader(req.headers, 'x-aglit-model-account-pool-id') ??
    stringField(requestUrl.searchParams.get('poolId'));
  let codexPool = resolveCodexPool(config, requestedModelAccountPoolId);
  let bodyByteLength = 0;
  let transportBodyByteLength = 0;
  let responsesTransportMode: 'none' | 'full' | 'delta' = 'none';
  let requestedModel: string | null = null;
  let requestShape: ModelRequestShape | null = null;
  let responsesContinuationRewrite = defaultResponsesContinuationRewrite(
    Boolean(config.responsesStatefulRewriteEnabled)
  );
  let serviceTierRewrite = defaultServiceTierRewrite(
    Boolean(config.codexDisableFastPriorityServiceTier)
  );
  let reasoningEffortRewrite = defaultReasoningEffortRewrite(config.codexForceReasoningEffort);
  let responsesCompactionRewrite: ResponsesCompactionRewrite = {
    enabled: configuredPositiveNumber(config.codexResponsesCompactThresholdTokens) !== null,
    applied: false,
    thresholdTokens: configuredPositiveNumber(config.codexResponsesCompactThresholdTokens),
    reason:
      configuredPositiveNumber(config.codexResponsesCompactThresholdTokens) === null
        ? 'disabled'
        : 'not_evaluated',
  };
  let responsesContinuationCapture: ResponsesContinuationCapture = null;
  let responsesContinuationContext: ResponsesContinuationContext | null = null;
  const responseMetrics = createResponseMetrics();
  let claudeFailure: string | undefined;
  const attemptMetrics = createUpstreamAttemptMetrics();
  let requestedReasoningEffort: string | null = null;
  let requestedServiceTier: string | null = null;
  let poolMeasurementId: string | undefined;
  let poolRejectionReason: 'team_quota_exhausted' | undefined;
  res.on('finish', () => {
    if (requestPathname === '/health' || requestPathname === '/status') {
      return;
    }
    if (responseMetrics.usage) {
      const routedModel = attemptMetrics.routedModel || requestedModel;
      if (routedModel === GLM_FALLBACK_MODEL && res.statusCode < 400) {
        addGlmFallbackSpendUsd(
          config.glmFallbackSpendPath,
          estimateGlmFallbackCostUsd(responseMetrics.usage)
        );
      }
      const finishedTeam = singleHeader(req.headers, 'x-aglit-signature-version') === TEAM_POOL_SIGNATURE_VERSION
        ? signedTeamScope(req.headers) : undefined;
      if (finishedTeam && config.teamUsagePath && res.statusCode < 400 &&
          config.teamPoolIds?.includes(finishedTeam.poolId)) {
        recordTeamTokens(config.teamUsagePath, finishedTeam.teamId, responseMetrics.usage.totalTokens ?? 0);
      }
      recordUsageEvent(runtimeState, {
        atMs: requestStartedAt,
        statusCode: res.statusCode,
        authenticatedUserEmail,
        authenticatedUserId,
        companyId,
        companyTier,
        deviceId,
        workspaceId,
        sessionId,
        requestedModel,
        routedModel,
        usage: responseMetrics.usage,
      });
    }
    const logRecord = {
      event: 'model_proxy_request',
      method: req.method,
      url: req.url,
      statusCode: res.statusCode,
      dispatchId,
      ...(poolMeasurementId ? { poolMeasurementId, poolRejectionReason } : {}),
      authenticatedUserEmail,
      authenticatedUserId,
      companyId,
      companyTier,
      deviceId,
      deviceHost,
      workspaceId,
      sessionId,
      requestedModelAccountPoolId,
      modelAccountPoolId: codexPool.poolId,
      modelAccountPoolFallbackApplied: codexPool.fallbackApplied || undefined,
      requestedModel,
      requestedReasoningEffort,
      requestedServiceTier,
      bodyByteLength,
      transportBodyByteLength,
      responsesTransportMode,
      requestShape,
      responsesContinuationRewrite,
      responsesCompactionRewrite,
      serviceTierRewrite,
      reasoningEffortRewrite,
      responseByteLength: responseMetrics.responseByteLength,
      upstreamFirstByteMs:
        responseMetrics.firstResponseByteAtMs === null
          ? null
          : responseMetrics.firstResponseByteAtMs - requestStartedAt,
      maxResponseChunkGapMs: responseMetrics.maxResponseChunkGapMs || undefined,
      responseId: responseMetrics.responseId,
      responseCompleted: responseMetrics.responseCompleted || undefined,
      sseEventCount: responseMetrics.sseEventCount || undefined,
      // Error code and type only. Provider error bodies and messages can quote the prompt,
      // attachments or account details, and this record also carries account ids.
      responseError: responseMetrics.responseError
        ? { code: logSafeErrorToken(responseMetrics.responseError.code) ?? null }
        : undefined,
      responseErrorType:
        claudeFailure ?? (res.statusCode >= 400 ? upstreamErrorType(responseMetrics.textSample) : undefined),
      usage: responseMetrics.usage,
      upstreamAttempts: attemptMetrics.upstreamAttempts || undefined,
      codexSessionHeader: attemptMetrics.codexSessionHeader,
      codexHomeAttempts: attemptMetrics.codexHomeAttempts || undefined,
      codexHome: attemptMetrics.codexHome,
      codexAccountId: attemptMetrics.codexHome
        ? resolveCodexHomeAccountId(config, attemptMetrics.codexHome)
        : null,
      codexHomePoolSize: attemptMetrics.codexHomePoolSize,
      retriedAfter401: attemptMetrics.retriedAfter401 || undefined,
      rotatedAfterQuota: attemptMetrics.rotatedAfterQuota || undefined,
      routedModel: attemptMetrics.routedModel || undefined,
      routedProvider: res.getHeader('x-aglit-routed-provider') || undefined,
      routedAccountId: res.getHeader('x-aglit-routed-account-id') || undefined,
      fallbackProvider: attemptMetrics.fallbackProvider || undefined,
      startedAt: new Date(requestStartedAt).toISOString(),
      durationMs: Date.now() - requestStartedAt,
    };
    console.log(JSON.stringify(logRecord));
    writeRequestLog(config, logRecord);
  });

  if (requestPathname === '/health') {
    const codexHomes = config.backend === 'codex' ? resolveConfiguredCodexHomes(config) : [];
    const grokHomes = resolveConfiguredGrokHomes(config);
    const unavailableCodexHomeCount = Array.from(runtimeState.codexHomeFailures.entries()).filter(
      ([home, failure]) =>
        (codexHomes.includes(home) || grokHomes.includes(home)) && failure.retryAfterMs > Date.now()
    ).length;
    json(res, 200, {
      ok: true,
      sourceCommit: process.env.MODEL_PROXY_SOURCE_COMMIT || null,
      backend: config.backend ?? 'proxy',
      trustedWorkerPublicKeyFingerprint: trustedWorkerPublicKeyFingerprint(config),
      grokHomePoolSize: grokHomes.length,
      grokEnabled: grokHomes.length > 0 || Boolean(config.grokApiKey?.trim()),
      glmFallbackExpiresAt: GLM_FALLBACK_EXPIRES_AT,
      glmFallbackSpendLimitUsd: resolveGlmFallbackSpendLimitUsd(config.glmFallbackSpendLimitUsd),
      glmFallbackSpentUsd: currentGlmFallbackSpentUsd(config),
      glmFallbackActive:
        isGlmFallbackConfigured(config) &&
        !isGlmFallbackExpired() &&
        isGlmFallbackSpendAvailable(
          currentGlmFallbackSpentUsd(config),
          resolveGlmFallbackSpendLimitUsd(config.glmFallbackSpendLimitUsd)
        ),
      codexHomePoolSize: codexHomes.length,
      codexHomeSelectionStrategy: 'session_affinity',
      activeCodexHomeIndex:
        codexHomes.length > 0
          ? normalizeActiveCodexHomeIndex(runtimeState, codexHomes.length)
          : null,
      unavailableCodexHomeCount,
      codexRetryAfterQuotaRotation: config.codexRetryAfterQuotaRotation,
      codexDisableFastPriorityServiceTier: config.codexDisableFastPriorityServiceTier,
      codexForceReasoningEffort: config.codexForceReasoningEffort,
      responsesStatefulRewriteEnabled: config.responsesStatefulRewriteEnabled,
      codexResponsesCompactThresholdTokens: configuredPositiveNumber(
        config.codexResponsesCompactThresholdTokens
      ),
      codexHomeFailureCooldownMs: resolveCodexHomeFailureCooldownMs(config),
      responsesTransportCachePersistent: Boolean(config.responsesTransportCacheDir?.trim()),
    });
    return;
  }

  const wireBody = await readBody(req);
  transportBodyByteLength = wireBody.length;
  const localDispatch = requestedModelAccountPoolId?.startsWith('local:');
  if (localDispatch) {
    if (req.method !== 'POST' || !config.localSignerPublicKey || !config.resolveLocalSessionGrant) {
      json(res, 403, { error: 'Local model grant verification is unavailable.' });
      return;
    }
    if (singleHeader(req.headers, 'x-aglit-responses-transport')) {
      json(res, 403, { error: 'Local model transport is unavailable.' });
      return;
    }
    if (config.allowUnsignedRequests) {
      json(res, 403, { error: 'Signed local model dispatch is required.' });
      return;
    }
    const verification = verifyDispatch(req, wireBody, config);
    if (!verification.ok) {
      json(res, verification.status, { error: 'Unauthorized', message: verification.message });
      return;
    }
  }
  const transportDecode = decodeResponsesTransportBody(req.headers, wireBody, runtimeState);
  if (!transportDecode.ok) {
    res.setHeader('x-aglit-responses-cache-miss', '1');
    json(res, transportDecode.status, {
      error: 'Responses Transport Cache Miss',
      message: transportDecode.message,
    });
    return;
  }
  const body = transportDecode.body;
  customToolNamesByRequest.set(req, collectCodexCustomToolNames(body));
  responsesTransportMode = transportDecode.mode;
  bodyByteLength = body.length;
  const requestSummary = summarizeModelRequestBody(body);
  requestedModel = requestSummary.model;
  requestedReasoningEffort = requestSummary.reasoningEffort;
  requestedServiceTier = requestSummary.serviceTier;
  requestShape = requestSummary.shape;
  let isCodexResponsesRequest =
    config.backend === 'codex' &&
    req.method === 'POST' &&
    req.url &&
    (req.url === '/v1/responses' ||
      req.url.startsWith('/v1/responses?') ||
      requestPathname === '/backend-api/codex/responses');
  let codexHomeAffinityKey = isCodexResponsesRequest
    ? resolveCodexHomeAffinityKey(body, { sessionId })
    : null;
  if (!config.allowUnsignedRequests && !localDispatch) {
    const verification = verifyDispatch(req, body, config, true);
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
    // A signed POST is accepted once. The Worker signs every POST afresh and
    // never resends one; its GET retries reuse a nonce and stay allowed.
    if (req.method === 'POST') {
      const workerId = singleHeader(req.headers, 'x-aglit-worker-id');
      const nonceKey = `dispatch:${workerId}:${singleHeader(req.headers, 'x-aglit-request-nonce')}`;
      const now = Date.now();
      if ((runtimeState.localDispatchNonces.get(nonceKey) ?? 0) > now) {
        console.warn('[ModelProxy] Dispatch replay refused', { dispatchId, workerId, status: 409 });
        json(res, 409, { error: 'Conflict', message: 'Dispatch was already accepted.' });
        return;
      }
      for (const [key, expiry] of runtimeState.localDispatchNonces) {
        if (expiry <= now) runtimeState.localDispatchNonces.delete(key);
      }
      runtimeState.localDispatchNonces.set(nonceKey,
        Date.parse(singleHeader(req.headers, 'x-aglit-request-timestamp')!) + DISPATCH_SIGNATURE_TOLERANCE_SECONDS * 1000);
    }
  }

  const teamDispatch = singleHeader(req.headers, 'x-aglit-signature-version') === TEAM_POOL_SIGNATURE_VERSION;
  const teamScope = teamDispatch ? signedTeamScope(req.headers) : undefined;
  if (teamDispatch && !config.allowUnsignedRequests && !localDispatch && req.method === 'POST') {
    const nonce = singleHeader(req.headers, 'x-aglit-request-nonce');
    if (nonce) poolMeasurementId = createHash('sha256').update(nonce, 'utf8').digest('hex');
  }
  if (teamDispatch || config.teamPoolIds?.includes(normalizePoolId(requestedModelAccountPoolId))) {
    // A team pool is reachable only through a verified team-v1 dispatch, and never falls back.
    const pathname = requestPathname;
    const allowedPath =
      (req.method === 'POST' && (pathname === '/v1/responses' || pathname === '/backend-api/codex/responses')) ||
      (req.method === 'GET' && (pathname === '/v1/models' || pathname === '/backend-api/codex/models'));
    const grokRequest = req.method === 'POST' && isGrokRequestedModel(requestedModel);
    const geminiCommand = req.method === 'POST' && teamScope && /^gemini-[a-z0-9.-]+$/i.test(requestedModel ?? '')
      ? config.teamGeminiCommands?.[teamScope.poolId] : undefined;
    const claudeCommand = req.method === 'POST' && teamScope && /^claude-[a-z0-9.-]+$/i.test(requestedModel ?? '')
      ? config.teamClaudeCommands?.[teamScope.poolId] : undefined;
    const requiresOAuthAccount = /^(?:models\/)?(?:claude|gemini)(?:[-\/]|$)/i.test(requestedModel ?? '');
    const teamGrokHomes = grokRequest && teamScope ? resolveTeamGrokHomes(config, teamScope.poolId) : new Map<string, string>();
    if (!teamDispatch || !teamScope || config.allowUnsignedRequests || config.backend !== 'codex' ||
        codexPool.poolId === 'default' || (!claudeCommand && !geminiCommand && (grokRequest ? teamGrokHomes.size === 0 : codexPool.homes.length === 0)) ||
        codexPool.poolId !== teamScope.poolId || !allowedPath ||
        (req.method === 'POST' && (!requestedModel || (requiresOAuthAccount && !geminiCommand && !claudeCommand) ||
          requestedModel === GLM_FALLBACK_MODEL))) {
      json(res, 403, { error: 'team_pool_unavailable', message: 'The Aglit Account Pool is unavailable for this request.' });
      return;
    }
    if (req.method === 'POST' && config.teamUsagePath && teamScope.dailyTokenLimit !== UNLIMITED_TEAM_TOKENS &&
        teamTokensUsed(config.teamUsagePath, teamScope.teamId) >= teamScope.dailyTokenLimit) {
      poolRejectionReason = 'team_quota_exhausted';
      const now = Date.now();
      const retrySeconds = teamQuotaRetryAfterSeconds(config.teamUsagePath, teamScope.teamId, teamScope.dailyTokenLimit, now);
      const retryAt = new Date(now + retrySeconds * 1000).toUTCString();
      res.setHeader('Retry-After', String(retrySeconds));
      json(res, 429, { error: { type: 'aglit_model_proxy_error', code: 'team_quota_exhausted',
        message: `This team has used its rolling 24-hour Aglit Account Pool allowance. Try again after ${retryAt}.`, fallback_allowed: false } });
      return;
    }
    if (!config.teamUsagePath) {
      json(res, 503, { error: 'team_pool_unavailable', message: 'Team usage accounting is not configured.' });
      return;
    }
    // A stateful continuation belongs to its successful upstream account.
    // Restrict the already-authorized pool before either Responses transport
    // can rotate. An unknown or revoked assignment must not be guessed.
    if (!claudeCommand && !geminiCommand && codexHomeAffinityKey?.startsWith('prompt:aglit-chat-v1-') &&
        stringField((safeJsonParse(body) as Record<string, unknown> | null)?.previous_response_id)) {
      const poolId = grokRequest ? 'team-grok:' + teamScope.poolId : codexPool.poolId;
      const home = runtimeState.stickyHomesByAffinity.get(stickyHomeKey(poolId, codexHomeAffinityKey))?.home;
      if (!home || !(grokRequest ? teamGrokHomes.has(home) : codexPool.homes.includes(home)) ||
          (runtimeState.codexHomeFailures.get(home)?.retryAfterMs ?? 0) > Date.now()) {
        json(res, 409, { error: 'pool_continuation_unavailable' });
        return;
      }
      if (grokRequest) {
        for (const candidate of teamGrokHomes.keys()) if (candidate !== home) teamGrokHomes.delete(candidate);
      } else {
        codexPool = { ...codexPool, homes: [home] };
      }
    }
    if (claudeCommand) {
      const controller = new AbortController();
      const cancel = () => controller.abort();
      res.once('close', cancel);
      let stage = 'load';
      let reasonFor: ((error: unknown) => string | undefined) | undefined;
      try {
        const adapterPath = './claude-pool.js';
        const adapter = await import(adapterPath);
        stage = 'request_json';
        const request = JSON.parse(body.toString('utf8'));
        attemptMetrics.routedModel = requestedModel;
        attemptMetrics.upstreamAttempts += 1;
        stage = 'dispatch';
        reasonFor = adapter.claudeFailureReason;
        const { hostedClaudeFormat } = await import('./claude-format.js');
        const response = await adapter.dispatchClaudePool(
          claudeCommand, request, controller.signal, hostedClaudeFormat(request)
        );
        stage = 'forward';
        await pipeUpstreamResponse(req, res, response, responseMetrics);
      } catch (error) {
        // Keep the public contract stable. The request log needs a safe reason
        // even when the adapter throws before it produces a response body.
        const reason = stage === 'dispatch' ? logSafeErrorToken(reasonFor?.(error)) : undefined;
        // Unknown errors still need a searchable origin. Extract only the
        // module and line from our own code, never the exception or stack.
        const site = !reason && error instanceof Error
          ? error.stack?.match(/\n\s+at [^\n]*[\\/](claude-pool|native-responses|server)\.[jt]s:(\d{1,7}):\d+\)?(?:\n|$)/)
          : undefined;
        claudeFailure = 'claude_' + (reason ?? stage + '_failed' + (site ? '_' + site[1] + ':' + site[2] : ''));
        if (!res.headersSent && !res.destroyed) json(res, 503, { error: 'team_claude_unavailable' });
        else {
          // An interrupted response may never emit the normal finish record.
          console.warn('[ModelProxy] Claude response interrupted', { dispatchId, responseErrorType: claudeFailure });
          if (!res.destroyed) res.destroy();
        }
      } finally { res.off('close', cancel); }
      return;
    }
    if (geminiCommand) {
      const controller = new AbortController();
      const cancel = () => controller.abort();
      res.once('close', cancel);
      try {
        // The source-bound package build bundles the same native ACP adapter used by Desktop.
        const adapterPath = './antigravity-acp.js';
        const { antigravityConnection } = await import(adapterPath);
        const connection = await antigravityConnection({
          command: geminiCommand, requireUsage: true, lifetime: controller.signal,
          assertOwner: async () => { controller.signal.throwIfAborted(); },
        })();
        attemptMetrics.routedModel = requestedModel;
        attemptMetrics.upstreamAttempts += 1;
        const result = await connection.dispatch(JSON.parse(body.toString('utf8')), controller.signal);
        try { await pipeUpstreamResponse(req, res, result.response, responseMetrics); }
        finally { await result.release(); }
      } catch {
        if (!res.headersSent && !res.destroyed) json(res, 503, { error: 'team_gemini_unavailable' });
        else if (!res.destroyed) res.destroy();
      } finally { res.off('close', cancel); }
      return;
    }
    if (grokRequest) {
      await handleGrokBackendProxyRequest(req, res, body, config, runtimeState, responseMetrics, attemptMetrics, {
        affinityKey: codexHomeAffinityKey,
        teamPool: { id: teamScope.poolId, homes: teamGrokHomes },
      });
      return;
    }
  }

  if (requestedModelAccountPoolId?.startsWith('local:')) {
    const grantId = singleHeader(req.headers, 'x-aglit-local-grant-id');
    const nonce = singleHeader(req.headers, 'x-aglit-request-nonce');
    let grant: LocalModelSessionGrant | null = null;
    try {
      grant = grantId ? (config.resolveLocalSessionGrant?.(grantId) ?? null) : null;
    } catch {
      grant = null;
    }
    const now = Date.now();
    if (
      !grant ||
      !nonce ||
      !sessionId ||
      !requestedModel ||
      grant.ownerId !== authenticatedUserId ||
      grant.sessionId !== sessionId ||
      grant.model !== requestedModel ||
      !Number.isFinite(grant.expiresAt) ||
      grant.expiresAt <= now ||
      grant.expiresAt > now + 5 * 60_000 ||
      !['codex', 'grok', 'muse', 'antigravity', 'claude'].includes(grant.provider) ||
      runtimeState.localDispatchNonces.has(`${grantId}:${nonce}`)
    ) {
      json(res, 403, { error: 'Local model grant is unavailable.' });
      return;
    }
    if (config.localOAuthAccount) {
      const account = config.localOAuthAccount;
      if (config.allowUnsignedRequests || singleHeader(req.headers, 'x-aglit-signature-version') !== 'v3' ||
          account.ownerId !== authenticatedUserId || account.accountId !== grant.accountId ||
          account.provider !== grant.provider || req.method !== 'POST' ||
          !['/v1/responses', '/backend-api/codex/responses'].includes(requestPathname)) {
        json(res, 403, { error: 'Local OAuth account scope unavailable.' }); return;
      }
      for (const [key, expiry] of runtimeState.localDispatchNonces) {
        if (expiry <= now) runtimeState.localDispatchNonces.delete(key);
      }
      runtimeState.localDispatchNonces.set(`${grantId}:${nonce}`, grant.expiresAt);
      const controller = new AbortController(), abort = () => controller.abort();
      res.once('close', abort);
      let dispatched: Awaited<ReturnType<typeof account.library.dispatch>> | undefined;
      try {
        dispatched = await account.library.dispatch(body, controller.signal);
        attemptMetrics.upstreamAttempts += 1;
        attemptMetrics.routedModel = requestedModel;
        await pipeUpstreamResponse(req, res, dispatched.response, responseMetrics, {
          rewriteFunctionCallsToCustomTools: true,
        });
      } catch {
        if (!res.headersSent && !res.destroyed) json(res, 503, { error: 'Local OAuth model is unavailable.' });
        else if (!res.destroyed) res.destroy();
      } finally { res.off('close', abort); await dispatched?.release().catch(() => undefined); }
      return;
    }
    if (!['codex', 'grok'].includes(grant.provider)) {
      json(res, 403, { error: 'Local OAuth account is not connected.' }); return;
    }
    const scopedConfig =
      !config.allowUnsignedRequests &&
      singleHeader(req.headers, 'x-aglit-signature-version') === 'v3'
        ? resolveLocalAccountConfig(config, authenticatedUserId || '', requestedModelAccountPoolId)
        : null;
    const home =
      scopedConfig &&
      (grant.provider === 'codex'
        ? scopedConfig.codexAccountHomes?.[grant.accountId]
        : scopedConfig.grokAccountHomes?.[grant.accountId]);
    if (
      !scopedConfig ||
      !home ||
      (grant.provider === 'grok') !== isGrokRequestedModel(requestedModel)
    ) {
      json(res, 403, { error: 'Local model account scope unavailable.' });
      return;
    }
    for (const [key, expiry] of runtimeState.localDispatchNonces) {
      if (expiry <= now) runtimeState.localDispatchNonces.delete(key);
    }
    runtimeState.localDispatchNonces.set(`${grantId}:${nonce}`, grant.expiresAt);
    config =
      grant.provider === 'codex'
        ? {
            ...scopedConfig,
            codexHomes: [home],
            codexAccountHomes: { [grant.accountId]: home },
            codexAccountPools: { default: [grant.accountId] },
            grokHomes: [],
            grokAccountHomes: {},
          }
        : {
            ...scopedConfig,
            codexHomes: [],
            codexAccountHomes: {},
            codexAccountPools: { default: [] },
            grokHomes: [home],
            grokAccountHomes: { [grant.accountId]: home },
          };
    codexPool = resolveCodexPool(config, 'default');
    isCodexResponsesRequest =
      req.method === 'POST' &&
      (requestPathname === '/v1/responses' || requestPathname === '/backend-api/codex/responses');
    codexHomeAffinityKey = isCodexResponsesRequest
      ? resolveCodexHomeAffinityKey(body, { sessionId })
      : null;
    if (
      req.method === 'POST' &&
      (!requestedModel ||
        (!GROK_PROXY_MODEL_IDS.includes(requestedModel as (typeof GROK_PROXY_MODEL_IDS)[number]) &&
          !(config.localCodexModels || DEFAULT_LOCAL_CODEX_MODELS).includes(requestedModel)) ||
        (isGrokRequestedModel(requestedModel)
          ? resolveConfiguredGrokHomes(config).length === 0
          : resolveConfiguredCodexHomes(config).length === 0))
    ) {
      json(res, 403, { error: 'Requested local model is unavailable.' });
      return;
    }
  }

  if (requestPathname === '/status' && req.method === 'GET') {
    await handleStatusRequest(res, config, runtimeState, requestedModelAccountPoolId);
    return;
  }

  if (config.localAccountScoped && requestPathname === '/v1/models' && req.method === 'GET') {
    handleCodexModelsRequest(res, config);
    return;
  }

  const inferenceFormat =
    rewriteGrokProxyPath(requestPathname) === '/responses'
      ? 'responses'
      : rewriteGrokProxyPath(requestPathname) === '/chat/completions'
        ? 'chat_completions'
        : null;
  // Model routing stays behind signed dispatch verification and before any
  // Codex-specific reasoning/compaction rewrites or native backend fallback.
  if (requestedModel === GLM_FALLBACK_MODEL) {
    if (req.method !== 'POST' || !inferenceFormat) {
      json(res, 400, { error: 'GLM supports Responses and Chat Completions inference.' });
      return;
    }
    const controller = new AbortController();
    const onClose = () => controller.abort();
    res.once('close', onClose);
    const timeout = setTimeout(() => controller.abort(), 300_000);
    try {
      attemptMetrics.upstreamAttempts += 1;
      attemptMetrics.routedModel = GLM_FALLBACK_MODEL;
      const upstream = await forwardGlmFallback(
        body,
        config,
        JSON.stringify([authenticatedUserEmail, deviceId, sessionId]),
        controller.signal,
        Date.now(),
        {
          spentUsd: currentGlmFallbackSpentUsd(config),
          spendLimitUsd: resolveGlmFallbackSpendLimitUsd(config.glmFallbackSpendLimitUsd),
        },
        inferenceFormat
      );
      res.setHeader('x-aglit-model-route', GLM_FALLBACK_MODEL);
      res.setHeader('x-aglit-routed-provider', 'glm');
      stickProviderAssignment(runtimeState, codexHomeAffinityKey, 'glm');
      await pipeUpstreamResponse(req, res, upstream, responseMetrics, {
        rewriteFunctionCallsToCustomTools: inferenceFormat === 'responses',
      });
    } catch {
      if (!res.headersSent && !res.destroyed) {
        json(res, 502, { error: 'GLM compatibility service request failed.' });
      } else if (!res.destroyed) {
        res.destroy();
      }
    } finally {
      clearTimeout(timeout);
      res.off('close', onClose);
    }
    return;
  }

  let forwardedBody = body;
  const managedImage = teamDispatch && isCodexResponsesRequest && requestPathname === '/v1/responses' &&
    requestShape?.toolTypes.includes('image_generation') ? managedImageRequest(body) : null;
  if (managedImage) {
    forwardedBody = managedImage;
  } else if (isCodexResponsesRequest) {
    forwardedBody = sanitizeCodexResponsesBody(forwardedBody, { preserveNativeTools: true }).body;
    const serviceTierRewriteResult = maybeRewriteFastPriorityServiceTier(forwardedBody, config);
    forwardedBody = serviceTierRewriteResult.body;
    serviceTierRewrite = serviceTierRewriteResult.rewrite;
    const reasoningEffortRewriteResult = maybeRewriteCodexReasoningEffort(forwardedBody, config);
    forwardedBody = reasoningEffortRewriteResult.body;
    reasoningEffortRewrite = reasoningEffortRewriteResult.rewrite;
    const responsesCompactionRewriteResult = maybeAddResponsesContextManagement(
      forwardedBody,
      config
    );
    forwardedBody = responsesCompactionRewriteResult.body;
    responsesCompactionRewrite = responsesCompactionRewriteResult.rewrite;
    responsesContinuationContext = {
      originalBody: forwardedBody,
      metadata: {
        authenticatedUserEmail,
        deviceId,
        sessionId,
        poolId: codexPool.poolId,
      },
      rewrite: responsesContinuationRewrite,
      capture: null,
    };
  }

  const grokHomes = resolveConfiguredGrokHomes(config);
  const grokEnabled = !teamDispatch && (grokHomes.length > 0 || Boolean(config.grokApiKey?.trim()));
  const grokWasExplicitlyRequested = isGrokRequestedModel(requestedModel);
  if (
    grokEnabled &&
    grokWasExplicitlyRequested &&
    req.method === 'POST' &&
    isGrokProxyPostPath(requestPathname)
  ) {
    const grokWrote = await handleGrokBackendProxyRequest(
      req,
      res,
      forwardedBody,
      config,
      runtimeState,
      responseMetrics,
      attemptMetrics,
      {
        writeFailure: true,
        affinityKey: codexHomeAffinityKey,
      }
    );
    if (grokWrote) {
      return;
    }
  }

  if (
    config.backend === 'codex' &&
    (isNativeCodexRelayPath(requestPathname) ||
      (req.method === 'POST' && requestPathname === '/backend-api/wham/realtime/calls'))
  ) {
    await handleNativeCodexBackendRelayRequest(
      req,
      res,
      forwardedBody,
      config,
      runtimeState,
      responseMetrics,
      attemptMetrics,
      codexPool,
      codexHomeAffinityKey,
      responsesContinuationContext
    );
    if (responsesContinuationContext) {
      responsesContinuationRewrite = responsesContinuationContext.rewrite;
      responsesContinuationCapture = responsesContinuationContext.capture;
    }
    updateResponsesContinuationState(runtimeState, responsesContinuationCapture, responseMetrics);
    return;
  }

  if (
    grokEnabled &&
    req.method === 'GET' &&
    (req.url === '/v1/models' || req.url?.startsWith('/v1/models?'))
  ) {
    handleCodexModelsRequest(res, config);
    return;
  }

  if (
    config.backend === 'codex' &&
    ((req.method === 'POST' &&
      (req.url === '/v1/responses' || req.url?.startsWith('/v1/responses?'))) ||
      (req.method === 'GET' && (req.url === '/v1/models' || req.url?.startsWith('/v1/models?'))))
  ) {
    await handleCodexBackendProxyRequest(
      req,
      res,
      forwardedBody,
      config,
      runtimeState,
      responseMetrics,
      attemptMetrics,
      codexPool,
      codexHomeAffinityKey,
      responsesContinuationContext,
      Boolean(managedImage)
    );
    if (responsesContinuationContext) {
      responsesContinuationRewrite = responsesContinuationContext.rewrite;
      responsesContinuationCapture = responsesContinuationContext.capture;
    }
    updateResponsesContinuationState(runtimeState, responsesContinuationCapture, responseMetrics);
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
    attemptMetrics.upstreamAttempts += 1;
    upstream = await fetch(upstreamUrl, {
      method: req.method,
      headers,
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : new Uint8Array(forwardedBody),
    });
  } catch (error) {
    json(res, 502, {
      error: 'Bad Gateway',
      message: error instanceof Error ? error.message : 'Upstream request failed.',
    });
    return;
  }

  await pipeUpstreamResponse(req, res, upstream, responseMetrics);
};

const withModelProxyRuntimeDefaults = (config: ServiceConfig): ServiceConfig => ({
  ...config,
  codexRetryAfterQuotaRotation: config.codexRetryAfterQuotaRotation !== false,
  glmFallbackSpendLimitUsd: resolveGlmFallbackSpendLimitUsd(config.glmFallbackSpendLimitUsd),
});

const createModelProxyRuntimeState = (config: ServiceConfig): RuntimeState => ({
  localDispatchNonces: new Map(),
  activeCodexHomeIndex: 0,
  activeCodexHomeIndexesByPool: new Map(),
  nextCodexHomeIndexesByPool: new Map(),
  stickyHomesByAffinity: new Map(),
  stickyProviderByAffinity: new Map(),
  codexHomeFailures: new Map(),
  responsesContinuations: new Map(),
  responsesTransportBodies: new Map(),
  responsesTransportCacheDir: config.responsesTransportCacheDir,
  usageEvents: [],
});

export const createModelProxyServer = (config: ServiceConfig) => {
  const normalizedConfig: ServiceConfig = withModelProxyRuntimeDefaults(config);
  const runtimeState = createModelProxyRuntimeState(normalizedConfig);
  const server = http.createServer((req, res) => {
    void handleProxyRequest(req, res, normalizedConfig, runtimeState).catch(error => {
      if (
        (error as NodeJS.ErrnoException).code === 'ERR_STREAM_PREMATURE_CLOSE' &&
        (req.aborted || req.destroyed || res.destroyed)
      ) {
        return;
      }
      console.error('[ModelProxy] Unhandled request failure:', error);
      if (!res.headersSent) {
        json(res, 500, { error: 'Internal Server Error' });
      } else {
        res.destroy(error instanceof Error ? error : undefined);
      }
    });
  });
  server.on('upgrade', (req, socket, head) => {
    void handleNativeCodexBackendUpgrade(req, socket, head, normalizedConfig, runtimeState).catch(
      error => {
        console.error('[ModelProxy] Unhandled upgrade failure:', error);
        socket.write(
          `HTTP/1.1 502 Bad Gateway\r\nContent-Type: text/plain\r\n\r\n${error instanceof Error ? error.message : String(error)}`
        );
        socket.end();
      }
    );
  });
  return server;
};

export const createModelProxyHttp2Server = (config: ServiceConfig) => {
  const normalizedConfig: ServiceConfig = withModelProxyRuntimeDefaults(config);
  const runtimeState = createModelProxyRuntimeState(normalizedConfig);
  return http2.createServer(
    { maxSessionMemory: MODEL_PROXY_HTTP2_MAX_SESSION_MEMORY_MB },
    (req, res) => {
      const incomingRequest = req as unknown as IncomingMessage;
      const serverResponse = res as unknown as ServerResponse;
      void handleProxyRequest(
        incomingRequest,
        serverResponse,
        normalizedConfig,
        runtimeState
      ).catch(error => {
        if (
          (error as NodeJS.ErrnoException).code === 'ERR_STREAM_PREMATURE_CLOSE' &&
          (incomingRequest.aborted || incomingRequest.destroyed || serverResponse.destroyed)
        ) {
          return;
        }
        console.error('[ModelProxy] Unhandled HTTP/2 request failure:', error);
        if (!res.headersSent) {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'Internal Server Error' }));
        } else {
          res.destroy(error instanceof Error ? error : undefined);
        }
      });
    }
  );
};

/** Operator-owned, host-local account bindings. A team grant selects a pool, never a path. */
function readTeamProviderBindings(file: string | undefined): {
  gatewayKeys: NonNullable<ServiceConfig['teamGatewayKeys']>;
  grok: NonNullable<ServiceConfig['teamGrokHomes']>;
  gemini: Record<string, string>;
  claude: Record<string, string>;
} {
  if (!file) return { gatewayKeys: {}, grok: {}, gemini: {}, claude: {} };
  if (realpathSync(file) !== file) throw Error('Original model pool binding file required.');
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.uid !== process.getuid?.() || info.nlink !== 1 ||
        (info.mode & 0o077) || info.size < 2 || info.size > 65536)
      throw Error('Private model pool binding file required.');
    const value = JSON.parse(readFileSync(fd, 'utf8'));
    const gatewayKeys: NonNullable<ServiceConfig['teamGatewayKeys']> = Object.create(null);
    const grok: NonNullable<ServiceConfig['teamGrokHomes']> = Object.create(null);
    const claude: Record<string, string> = Object.create(null);
    const gemini: Record<string, string> = Object.create(null);
    for (const [pool, binding] of Object.entries(value)) {
      if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(pool) || pool === 'default' ||
          !binding || typeof binding !== 'object') throw Error('Invalid team provider binding.');
      if ('teamGatewayKeys' in binding) {
        const keys = binding.teamGatewayKeys;
        if (!keys || typeof keys !== 'object' || Array.isArray(keys)) throw Error('Invalid team gateway keys.');
        const tenants: Record<string, string> = Object.create(null);
        for (const [teamId, publicKey] of Object.entries(keys)) {
          if (!teamId || teamId.length > 200 || typeof publicKey !== 'string') throw Error('Invalid team gateway identity.');
          const der = Buffer.from(normalizePublicKeyMaterial(publicKey), 'base64');
          const key = createPublicKey({ key: der, format: 'der', type: 'spki' });
          if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048)
            throw Error('RSA team gateway public key required.');
          tenants[teamId] = der.toString('base64');
        }
        gatewayKeys[pool] = tenants;
      }
      if ('grok' in binding) {
        if (!Array.isArray(binding.grok) || !binding.grok.length ||
            binding.grok.some(member => typeof member?.home !== 'string' ||
              !member.home.startsWith('/') || !/^[a-f0-9]{64}$/.test(member.accountId)))
          throw Error('Invalid team Grok binding.');
        grok[pool] = binding.grok;
      }
      for (const [key, commands] of [['geminiCommand', gemini], ['claudeCommand', claude]] as const) {
        if (!(key in binding)) continue;
        const command = (binding as Record<string, unknown>)[key];
        if (typeof command !== 'string' || realpathSync(command) !== command)
          throw Error('Original provider executable required.');
        const executable = lstatSync(command);
        if (!executable.isFile() || ![0, info.uid].includes(executable.uid) ||
            (executable.mode & 0o022) || !(executable.mode & 0o111))
          throw Error('Protected provider executable required.');
        commands[pool] = command;
      }
    }
    return { gatewayKeys, grok, gemini, claude };
  } finally { closeSync(fd); }
}

export const loadConfigFromEnv = (env: NodeJS.ProcessEnv = process.env): ServiceConfig => {
  let glmFallbackApiKey = env.MODEL_PROXY_GLM_FALLBACK_API_KEY?.trim() || null;
  if (env.MODEL_PROXY_GLM_FALLBACK_API_KEY_FILE?.trim()) {
    try {
      const file = env.MODEL_PROXY_GLM_FALLBACK_API_KEY_FILE.trim();
      const stat = statSync(file);
      if (!stat.isFile() || (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)) {
        throw new Error('insecure credential permissions');
      }
      glmFallbackApiKey = readFileSync(file, 'utf8').trim();
      if (!glmFallbackApiKey) throw new Error('empty credential');
    } catch {
      throw new Error('GLM sidecar credential file must exist, be nonempty, and be owner-only.');
    }
  }
  const bindings = readTeamProviderBindings(env.MODEL_PROXY_TEAM_PROVIDER_BINDINGS_FILE);
  const backend = env.MODEL_PROXY_BACKEND === 'codex' ? 'codex' : 'proxy';
  const upstreamBaseUrl = env.MODEL_PROXY_UPSTREAM_BASE_URL?.trim() || null;
  if (backend === 'proxy' && !upstreamBaseUrl && !env.MODEL_PROXY_HERMES_BACKEND_BASE_URL?.trim()) {
    throw new Error('MODEL_PROXY_UPSTREAM_BASE_URL is required when MODEL_PROXY_BACKEND is proxy.');
  }
  const hourlyTokenLimit = Number.parseInt(env.MODEL_PROXY_HOURLY_TOKEN_LIMIT || '', 10);
  const weeklyTokenLimit = Number.parseInt(env.MODEL_PROXY_WEEKLY_TOKEN_LIMIT || '', 10);
  const codexResponsesCompactThresholdTokens = Number.parseInt(
    env.MODEL_PROXY_CODEX_RESPONSES_COMPACT_THRESHOLD_TOKENS || '',
    10
  );
  const fastPriorityDisableFlag =
    env.MODEL_PROXY_CODEX_DISABLE_FAST_PRIORITY_SERVICE_TIER?.trim().toLowerCase() ?? 'false';
  const responsesStatefulRewriteFlag =
    env.MODEL_PROXY_RESPONSES_STATEFUL_REWRITE?.trim().toLowerCase();
  const codexForceReasoningEffortFlag =
    env.MODEL_PROXY_CODEX_FORCE_REASONING_EFFORT?.trim().toLowerCase();
  const parseObjectJson = <T extends Record<string, unknown>>(
    value: string | undefined
  ): T | undefined => {
    if (!value?.trim()) {
      return undefined;
    }
    try {
      const parsed = JSON.parse(value) as unknown;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as T)
        : undefined;
    } catch (error) {
      console.warn('[ModelProxy] Ignoring invalid JSON environment config', {
        message: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  };
  const codexAccountHomes = parseObjectJson<Record<string, string>>(
    env.MODEL_PROXY_CODEX_ACCOUNT_HOMES_JSON
  );
  const codexAccountPools = parseObjectJson<Record<string, string[]>>(
    env.MODEL_PROXY_CODEX_ACCOUNT_POOLS_JSON
  );
  const grokAccountHomes = parseObjectJson<Record<string, string>>(
    env.MODEL_PROXY_GROK_ACCOUNT_HOMES_JSON
  );
  let localAccountOwners: ServiceConfig['localAccountOwners'];
  if (env.MODEL_PROXY_LOCAL_ACCOUNT_OWNERS_JSON) {
    try {
      const parsed: unknown = JSON.parse(env.MODEL_PROXY_LOCAL_ACCOUNT_OWNERS_JSON);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
      for (const [ownerId, accounts] of Object.entries(parsed)) {
        if (
          !ownerId ||
          !accounts ||
          typeof accounts !== 'object' ||
          Array.isArray(accounts) ||
          !('codex' in accounts) ||
          !('grok' in accounts)
        )
          throw new Error();
      }
      localAccountOwners = parsed as ServiceConfig['localAccountOwners'];
    } catch {
      throw new Error(
        'MODEL_PROXY_LOCAL_ACCOUNT_OWNERS_JSON must map owner ids to Codex and Grok account homes.'
      );
    }
  }

  return {
    host: env.MODEL_PROXY_HOST?.trim() || DEFAULT_HOST,
    port: Number.parseInt(env.MODEL_PROXY_PORT || String(DEFAULT_PORT), 10),
    http2Port: Number.parseInt(env.MODEL_PROXY_HTTP2_PORT || String(DEFAULT_HTTP2_PORT), 10),
    upstreamBaseUrl: upstreamBaseUrl ? upstreamBaseUrl.replace(/\/+$/, '') : null,
    upstreamAuthorization: env.MODEL_PROXY_UPSTREAM_AUTHORIZATION?.trim() || null,
    backend,
    codexCliPath: env.MODEL_PROXY_CODEX_CLI_PATH?.trim() || 'codex',
    codexHome: env.MODEL_PROXY_CODEX_HOME?.trim() || `${process.env.HOME}/.codex`,
    codexHomes: (env.MODEL_PROXY_CODEX_HOMES || '')
      .split(pathDelimiter)
      .map(home => home.trim())
      .filter(Boolean),
    codexAccountHomes,
    codexAccountPools,
    localAccountOwners,
    localCodexModels: (env.MODEL_PROXY_LOCAL_CODEX_MODELS || DEFAULT_LOCAL_CODEX_MODELS.join(','))
      .split(',')
      .map(model => model.trim())
      .filter(Boolean),
    grokApiBaseUrl: env.MODEL_PROXY_GROK_API_BASE_URL?.trim() || DEFAULT_GROK_API_BASE_URL,
    grokHome: env.MODEL_PROXY_GROK_HOME?.trim() || `${process.env.HOME}/.grok`,
    grokHomes: (env.MODEL_PROXY_GROK_HOMES || '')
      .split(pathDelimiter)
      .map(home => home.trim())
      .filter(Boolean),
    grokAccountHomes,
    teamGatewayKeys: bindings.gatewayKeys,
    teamGeminiCommands: bindings.gemini,
    teamClaudeCommands: bindings.claude,
    teamGrokHomes: { ...parseObjectJson<NonNullable<ServiceConfig['teamGrokHomes']>>(env.MODEL_PROXY_TEAM_GROK_HOMES_JSON), ...bindings.grok },
    grokOAuthTokenUrl: env.MODEL_PROXY_GROK_OAUTH_TOKEN_URL?.trim() || DEFAULT_GROK_OAUTH_TOKEN_URL,
    grokOAuthClientId: env.MODEL_PROXY_GROK_OAUTH_CLIENT_ID?.trim() || DEFAULT_GROK_OAUTH_CLIENT_ID,
    grokApiKey: env.MODEL_PROXY_GROK_API_KEY?.trim() || env.XAI_API_KEY?.trim() || null,
    glmFallbackBaseUrl: env.MODEL_PROXY_GLM_FALLBACK_BASE_URL?.trim() || null,
    glmFallbackApiKey,
    glmFallbackSpendLimitUsd: (() => {
      const parsed = Number.parseFloat(env.MODEL_PROXY_GLM_FALLBACK_SPEND_LIMIT_USD || '');
      return Number.isFinite(parsed) && parsed >= 0 ? parsed : GLM_FALLBACK_SPEND_LIMIT_USD;
    })(),
    teamPoolIds: (env.MODEL_PROXY_TEAM_POOL_IDS || '').split(',').map(value => value.trim().toLowerCase())
      .filter(value => /^[a-z0-9][a-z0-9._-]{0,63}$/.test(value) && value !== 'default' && !value.startsWith('local')),
    teamUsagePath:
      env.MODEL_PROXY_TEAM_USAGE_PATH?.trim() ||
      join(process.env.HOME || '.', '.aglit-ai', 'runtime', 'model-proxy-team-usage.json'),
    glmFallbackSpendPath:
      env.MODEL_PROXY_GLM_FALLBACK_SPEND_PATH?.trim() ||
      join(process.env.HOME || '.', '.aglit-ai', 'runtime', 'model-proxy-glm-spend.json'),
    codexExtraPath: env.MODEL_PROXY_CODEX_EXTRA_PATH?.trim() || null,
    codexBackendBaseUrl:
      env.MODEL_PROXY_CODEX_BACKEND_BASE_URL?.trim() || 'https://chatgpt.com/backend-api/codex',
    codexClientVersion: env.MODEL_PROXY_CODEX_CLIENT_VERSION?.trim() || undefined,
    codexRefreshTokenUrl:
      env.MODEL_PROXY_CODEX_REFRESH_TOKEN_URL?.trim() ||
      env.CODEX_REFRESH_TOKEN_URL_OVERRIDE?.trim() ||
      CODEX_REFRESH_TOKEN_URL,
    codexRefreshTimeoutMs: Number.parseInt(
      env.MODEL_PROXY_CODEX_REFRESH_TIMEOUT_MS || String(CODEX_REFRESH_TIMEOUT_MS),
      10
    ),
    codexRefreshProbeEnabled:
      env.MODEL_PROXY_CODEX_REFRESH_PROBE_ENABLED === '1' ||
      env.MODEL_PROXY_CODEX_REFRESH_PROBE_ENABLED === 'true',
    codexHomeFailureCooldownMs: Number.parseInt(
      env.MODEL_PROXY_CODEX_HOME_FAILURE_COOLDOWN_MS || String(CODEX_HOME_FAILURE_COOLDOWN_MS),
      10
    ),
    codexRetryAfterQuotaRotation:
      env.MODEL_PROXY_CODEX_RETRY_AFTER_QUOTA_ROTATION === '1' ||
      env.MODEL_PROXY_CODEX_RETRY_AFTER_QUOTA_ROTATION === 'true',
    codexDisableFastPriorityServiceTier:
      fastPriorityDisableFlag === '1' ||
      fastPriorityDisableFlag === 'true' ||
      fastPriorityDisableFlag === 'yes',
    codexForceReasoningEffort:
      codexForceReasoningEffortFlag === '0' ||
      codexForceReasoningEffortFlag === 'false' ||
      codexForceReasoningEffortFlag === 'no' ||
      codexForceReasoningEffortFlag === 'none'
        ? null
        : codexForceReasoningEffortFlag || null,
    responsesStatefulRewriteEnabled:
      responsesStatefulRewriteFlag === '1' || responsesStatefulRewriteFlag === 'true',
    codexResponsesCompactThresholdTokens:
      Number.isFinite(codexResponsesCompactThresholdTokens) &&
      codexResponsesCompactThresholdTokens > 0
        ? codexResponsesCompactThresholdTokens
        : null,
    requestLogPath: env.MODEL_PROXY_REQUEST_LOG_PATH?.trim() || null,
    requestLogMaxBytes: configuredPositiveInteger(
      env.MODEL_PROXY_REQUEST_LOG_MAX_BYTES,
      DEFAULT_REQUEST_LOG_MAX_BYTES
    ),
    requestLogMaxFiles: configuredPositiveInteger(
      env.MODEL_PROXY_REQUEST_LOG_MAX_FILES,
      DEFAULT_REQUEST_LOG_MAX_FILES
    ),
    responsesTransportCacheDir: env.MODEL_PROXY_RESPONSES_TRANSPORT_CACHE_DIR?.trim() || null,
    nativeBrowserStateDir: env.MODEL_PROXY_NATIVE_BROWSER_STATE_DIR?.trim() || undefined,
    hourlyTokenLimit:
      Number.isFinite(hourlyTokenLimit) && hourlyTokenLimit > 0 ? hourlyTokenLimit : null,
    weeklyTokenLimit:
      Number.isFinite(weeklyTokenLimit) && weeklyTokenLimit > 0 ? weeklyTokenLimit : null,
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
  const http2Server = createModelProxyHttp2Server(config);
  const sessions = new Set<http2.ServerHttp2Session>();
  http2Server.on('session', session => {
    sessions.add(session);
    session.once('close', () => sessions.delete(session));
  });
  let draining = false;
  const drain = () => {
    if (draining) return;
    draining = true;
    let closed = 0;
    const finished = () => { if (++closed === 2) process.exit(0); };
    server.close(finished);
    http2Server.close(finished);
    for (const session of sessions) session.close();
  };
  process.on('SIGTERM', drain);
  process.on('SIGINT', drain);
  server.listen(config.port, config.host, () => {
    console.log(
      `[ModelProxy] Listening on http://${config.host}:${config.port} backend=${config.backend ?? 'proxy'}`
    );
  });
  http2Server.listen(config.http2Port, config.host, () => {
    console.log(
      `[ModelProxy] Listening on h2c://${config.host}:${config.http2Port} backend=${config.backend ?? 'proxy'}`
    );
  });
}
