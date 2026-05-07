import {
  constants,
  createHash,
  createPublicKey,
  timingSafeEqual,
  verify as verifySignature,
} from 'node:crypto';
import http, { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
import { URL } from 'node:url';

type ServiceConfig = {
  host: string;
  port: number;
  upstreamBaseUrl: string;
  upstreamAuthorization: string | null;
  trustedWorkerPublicKey?: string;
};

const DEFAULT_PORT = 49280;
const DEFAULT_HOST = '127.0.0.1';
const DISPATCH_SIGNATURE_TOLERANCE_SECONDS = 300;
const TRUSTED_WORKER_PUBLIC_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAoeWRN/V9J6sBqpQY2taCQ1kVfr1+bSYy16tApg04EPTzmjMXYHbsbjFj4/yIsE40CxN+ZmbpaPESkTOXz+Q72acmJ8pO6VJMr2kzIumzjuyn+vb3GsLbCdgnFyWg9Wfnqjs0KLc43nGfem/h9M0HfWDRqL1F/QswCdfFq5POKOzagTR9BdFH1DmlFLbzF5elbhtPmKwz9yWJRMUKFO7LCY/5PRVHpburW/wLE/rqhFsLT/6BX1CWApGCOOcH/fHD2TTrdkkK7Hdfrh2cd7w57vHPA4UD4KD80k+YWbMVUsSPwXfYk2SYL3Kddd6FfxCx04TRZYfaTcKzkTUYDmgYJwIDAQAB';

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
      'RSA-SHA256',
      Buffer.from(canonical),
      { key: publicKey, padding: constants.RSA_PKCS1_PADDING },
      Buffer.from(signature, 'base64url')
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

const singleHeader = (headers: IncomingHttpHeaders, name: string): string | null => {
  const value = headers[name.toLowerCase()];
  if (Array.isArray(value)) {
    return value[0] ?? null;
  }
  return typeof value === 'string' && value.trim() ? value.trim() : null;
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
  const canonical = buildCanonicalDispatch({
    method: req.method || 'GET',
    path: requestUrl,
    timestamp,
    nonce,
    workerId,
    bodySha256: actualBodySha,
  });

  if (version !== 'v1' || algorithm !== 'RSA-SHA256') {
    return { ok: false, status: 401, message: 'Unsupported dispatch signature algorithm.' };
  }
  if (
    !verifyRsaSha256(
      config.trustedWorkerPublicKey ?? TRUSTED_WORKER_PUBLIC_KEY,
      canonical,
      signature
    )
  ) {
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
    'x-aglit-signature-algorithm',
    'x-aglit-signature-version',
    'x-aglit-worker-id',
  ]);

  for (const [key, value] of Object.entries(headers)) {
    if (blocked.has(key.toLowerCase()) || value === undefined) {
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

const handleProxyRequest = async (
  req: IncomingMessage,
  res: ServerResponse,
  config: ServiceConfig
) => {
  if (req.url === '/health') {
    json(res, 200, { ok: true });
    return;
  }

  const body = await readBody(req);
  const verification = verifyDispatch(req, body, config);
  if (!verification.ok) {
    json(res, verification.status, {
      error: 'Unauthorized',
      message: verification.message,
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

export const createModelProxyServer = (config: ServiceConfig) =>
  http.createServer((req, res) => {
    void handleProxyRequest(req, res, config).catch(error => {
      console.error('[ModelProxy] Unhandled request failure:', error);
      if (!res.headersSent) {
        json(res, 500, { error: 'Internal Server Error' });
      } else {
        res.destroy(error instanceof Error ? error : undefined);
      }
    });
  });

export const loadConfigFromEnv = (env: NodeJS.ProcessEnv = process.env): ServiceConfig => {
  const upstreamBaseUrl = env.MODEL_PROXY_UPSTREAM_BASE_URL?.trim();
  if (!upstreamBaseUrl) {
    throw new Error('MODEL_PROXY_UPSTREAM_BASE_URL is required.');
  }

  return {
    host: env.MODEL_PROXY_HOST?.trim() || DEFAULT_HOST,
    port: Number.parseInt(env.MODEL_PROXY_PORT || String(DEFAULT_PORT), 10),
    upstreamBaseUrl: upstreamBaseUrl.replace(/\/+$/, ''),
    upstreamAuthorization: env.MODEL_PROXY_UPSTREAM_AUTHORIZATION?.trim() || null,
  };
};

if (import.meta.url === `file://${process.argv[1]}`) {
  const config = loadConfigFromEnv();
  const server = createModelProxyServer(config);
  server.listen(config.port, config.host, () => {
    console.log(
      `[ModelProxy] Listening on http://${config.host}:${config.port} -> ${config.upstreamBaseUrl}`
    );
  });
}
