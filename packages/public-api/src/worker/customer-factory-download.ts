import { createHash } from 'node:crypto';
import { Hono } from 'hono';
import type { R2Bucket, R2ObjectBody } from '@cloudflare/workers-types';
import { parsePublication, publicationPrefix, partKey } from '../../../../scripts/deploy/customer-mac-factory-publication-contract.cjs';

type FactoryEnv = { AGLIT_ARTIFACTS?: R2Bucket };
const unavailable = () => new Response('Not Found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
const invalid = () => new Error('Customer factory download validation failed');

async function readManifest(object: R2ObjectBody): Promise<unknown> {
  if (object.size < 1 || object.size > 262144) {
    await object.body.cancel();
    throw invalid();
  }
  const reader = (object.body as unknown as ReadableStream<Uint8Array>).getReader();
  const chunks: Uint8Array[] = []; let total = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      total += next.value.byteLength;
      if (total > object.size) throw invalid();
      chunks.push(next.value);
    }
    if (total !== object.size) throw invalid();
    const bytes = new Uint8Array(total); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
}

/** Exact metadata-free public exception; the private manifest is the publication commit. */
export function createCustomerFactoryDownloadWorker(): Hono<{ Bindings: FactoryEnv }> {
  const app = new Hono<{ Bindings: FactoryEnv }>();
  app.get('/api/downloads/customer/mac/factories/:archiveName', async c => {
    const name = c.req.param('archiveName');
    if (new URL(c.req.url).search || !/^[a-f0-9]{64}\.tvm$/.test(name)) {
      return new Response('Bad Request', { status: 400, headers: { 'Cache-Control': 'no-store' } });
    }
    const bucket = c.env.AGLIT_ARTIFACTS;
    if (!bucket) return unavailable();
    const sha256 = name.slice(0, -4);
    let manifest;
    let first: R2ObjectBody | null;
    try {
      const object = await bucket.get(`${publicationPrefix(sha256)}/manifest.json`);
      if (!object) return unavailable();
      manifest = parsePublication(await readManifest(object), sha256);
      first = await bucket.get(partKey(sha256, 0));
      if (!first) return unavailable();
      if (first.size !== manifest.parts[0].bytes) { await first.body.cancel(); return unavailable(); }
    } catch { return unavailable(); }

    // One active R2 reader, one caller-requested chunk; cancellation closes the original body.
    let reader = (first.body as unknown as ReadableStream<Uint8Array>).getReader();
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
            const object = await bucket.get(partKey(sha256, index));
            if (cancelled) { await object?.body.cancel(); return; }
            if (!object) throw invalid();
            if (object.size !== manifest.parts[index].bytes) { await object.body.cancel(); throw invalid(); }
            reader = (object.body as unknown as ReadableStream<Uint8Array>).getReader();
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
