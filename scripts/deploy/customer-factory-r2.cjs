'use strict';
// Existing machine authority only. Fixed factory namespace; create-once S3 writes.
const { createHash, createHmac } = require('node:crypto');
const { resolveCloudflareDeployToken } = require('./cloudflare-deploy-auth.cjs');
const ACCOUNT = '8ccd8a0c0c37fbe50594937c55680004';
const BUCKET = 'aglit-package-artifacts';
const denied = () => new Error('Customer factory storage unavailable; preserve original publication inputs');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
async function bounded(response, limit) {
  if (!response.body) throw denied();
  const reader = response.body.getReader(); const chunks = []; let size = 0;
  try {
    for (;;) {
      const next = await reader.read(); if (next.done) break;
      size += next.value.byteLength; if (size > limit) throw denied();
      chunks.push(Buffer.from(next.value));
    }
    return Buffer.concat(chunks, size);
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
}
function objectLimit(key) {
  const match = /^desktop\/customer-factories\/mac\/[a-f0-9]{64}\/(manifest\.json|parts\/([0-9]{6}))$/.exec(key);
  if (!match || (match[2] !== undefined && Number(match[2]) >= 1024)) throw denied();
  return match[1] === 'manifest.json' ? 262144 : 67108864;
}
async function identity() {
  const token = resolveCloudflareDeployToken();
  for (const resource of [`accounts/${ACCOUNT}/tokens/verify`, 'user/tokens/verify']) {
    const response = await fetch(`https://api.cloudflare.com/client/v4/${resource}`, {
      headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000), redirect: 'error',
    });
    if (!response.ok) { await response.body?.cancel(); continue; }
    const value = JSON.parse((await bounded(response, 65536)).toString('utf8'));
    if (value.success === true && value.result?.status === 'active' && /^[a-f0-9]{32}$/.test(value.result.id)) {
      // Cloudflare's documented conversion of an existing API token to S3 credentials.
      return { id: value.result.id, secret: sha(token) };
    }
  }
  throw denied();
}
function signedHeaders(credentials, method, url, body, contentType) {
  const date = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
  const hash = sha(body ?? Buffer.alloc(0));
  const values = { host: url.host, 'x-amz-content-sha256': hash, 'x-amz-date': date,
    ...(method === 'PUT' ? { 'if-none-match': '*', 'content-type': contentType } : {}) };
  const keys = Object.keys(values).sort(); const names = keys.join(';');
  const canonical = [method, url.pathname, '', keys.map(key => `${key}:${values[key]}\n`).join(''), names, hash].join('\n');
  const scope = `${date.slice(0, 8)}/auto/s3/aws4_request`;
  const hmac = (key, value) => createHmac('sha256', key).update(value).digest();
  let key = hmac('AWS4' + credentials.secret, date.slice(0, 8));
  for (const value of ['auto', 's3', 'aws4_request']) key = hmac(key, value);
  const signature = hmac(key, `AWS4-HMAC-SHA256\n${date}\n${scope}\n${sha(canonical)}`).toString('hex');
  key.fill(0);
  return { ...values, Authorization: `AWS4-HMAC-SHA256 Credential=${credentials.id}/${scope}, SignedHeaders=${names}, Signature=${signature}` };
}
async function customerFactoryStorage() {
  const credentials = await identity();
  const request = async (method, key, body, contentType) => {
    objectLimit(key);
    const url = new URL(`https://${ACCOUNT}.r2.cloudflarestorage.com/${BUCKET}/${key}`);
    try {
      return await fetch(url, { method, headers: signedHeaders(credentials, method, url, body, contentType),
        ...(body ? { body } : {}), signal: AbortSignal.timeout(120000), redirect: 'error' });
    } catch { throw denied(); } // A timed-out create is uncertain; never replay an overwriting write.
  };
  return Object.freeze({
    async get(key) {
      const limit = objectLimit(key); const response = await request('GET', key);
      if (response.status === 404) {
        const error = await bounded(response, 65536);
        if (!/<Code>NoSuchKey<\/Code>/.test(error.toString('utf8'))) throw denied();
        return null;
      }
      if (!response.ok) { await response.body?.cancel(); throw denied(); }
      return bounded(response, limit);
    },
    async create(key, body, contentType) {
      if (!Buffer.isBuffer(body) || !body.length || body.length > objectLimit(key) ||
          !['application/json', 'application/octet-stream'].includes(contentType)) throw denied();
      const response = await request('PUT', key, body, contentType);
      await response.body?.cancel();
      if (response.status === 412) return false;
      if (!response.ok) throw denied();
      return true;
    },
  });
}
module.exports = { customerFactoryStorage };
