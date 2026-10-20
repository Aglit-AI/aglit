import { createHash } from 'node:crypto';
import { Hono } from 'hono';
import { parsePublication, factoryAssetUrl } from '../../../../scripts/deploy/customer-mac-factory-publication-contract.cjs';

type FactoryEnv = Record<string, unknown>;
const unavailable = () => new Response('Not Found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
const invalid = () => new Error('Customer factory download validation failed');

async function readManifest(response: Response): Promise<unknown> {
  if (!response.body) throw invalid();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = []; let total = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      total += next.value.byteLength;
      if (total > 262144) throw invalid();
      chunks.push(next.value);
    }
    if (total < 1) throw invalid();
    const bytes = new Uint8Array(total); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
}

/** Fixed public GitHub assets only; no credential or caller-selected redirect. */
async function readAsset(sha256: string, index?: number): Promise<Response | null> {
  let url = new URL(factoryAssetUrl(sha256, index));
  for (let hop = 0; hop < 3; hop++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 120000);
    let response: Response;
    // Bound header discovery without expiring a healthy backpressured asset body.
    try { response = await fetch(url, { redirect: 'manual', signal: controller.signal }); }
    finally { clearTimeout(timeout); }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('Location');
      await response.body?.cancel();
      if (!location) throw invalid();
      url = new URL(location);
      if (url.protocol !== 'https:' || url.username || url.password || url.port ||
          !['release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(url.hostname)) throw invalid();
      continue;
    }
    if (response.status === 404) { await response.body?.cancel(); return null; }
    if (!response.ok || !response.body) { await response.body?.cancel(); throw invalid(); }
    return response;
  }
  throw invalid();
}

/** Exact metadata-free public exception; the published GitHub manifest is the publication commit. */
export function createCustomerFactoryDownloadWorker(): Hono<{ Bindings: FactoryEnv }> {
  const app = new Hono<{ Bindings: FactoryEnv }>();
  app.get('/api/downloads/customer/mac/factories/:archiveName', async c => {
    const name = c.req.param('archiveName');
    if (new URL(c.req.url).search || !/^[a-f0-9]{64}\.tvm$/.test(name)) {
      return new Response('Bad Request', { status: 400, headers: { 'Cache-Control': 'no-store' } });
    }
    const sha256 = name.slice(0, -4);
    let manifest;
    let first: Response | null;
    try {
      const object = await readAsset(sha256);
      if (!object) return unavailable();
      manifest = parsePublication(await readManifest(object), sha256);
      first = await readAsset(sha256, 0);
      if (!first) return unavailable();
    } catch { return unavailable(); }

    // One active GitHub asset reader, one caller-requested chunk; cancellation closes the original body.
    let reader = first.body!.getReader();
    let index = 0; let partBytes = 0; let bytes = 0; let cancelled = false;
    let partDigest = createHash('sha256'); const digest = createHash('sha256');
    const closeReader = async () => { await reader.cancel().catch(() => undefined); reader.releaseLock(); };
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          for (;;) {
            if (cancelled) return;
            const next = await reader.read();
            if (cancelled) return;
            if (!next.done) {
              partBytes += next.value.byteLength; bytes += next.value.byteLength;
              if (partBytes > manifest.parts[index].bytes || bytes > manifest.archiveBytes) throw invalid();
              partDigest.update(next.value); digest.update(next.value); controller.enqueue(next.value); return;
            }
            if (partBytes !== manifest.parts[index].bytes || partDigest.digest('hex') !== manifest.parts[index].sha256) throw invalid();
            reader.releaseLock(); index += 1;
            if (index === manifest.parts.length) {
              if (bytes !== manifest.archiveBytes || digest.digest('hex') !== sha256) throw invalid();
              controller.close(); return;
            }
            const object = await readAsset(sha256, index);
            if (cancelled) { await object?.body?.cancel(); return; }
            if (!object) throw invalid();
            reader = object.body!.getReader();
            partDigest = createHash('sha256'); partBytes = 0;
          }
        } catch {
          if (!cancelled) { cancelled = true; await closeReader().catch(() => undefined); controller.error(invalid()); }
        }
      },
      async cancel() { cancelled = true; await closeReader().catch(() => undefined); },
    }, { highWaterMark: 0 });
    return new Response(stream, { headers: {
      'Content-Type': 'application/octet-stream', 'Content-Length': String(manifest.archiveBytes),
      'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store, no-transform',
      'X-Content-Type-Options': 'nosniff',
    } });
  });
  return app;
}
