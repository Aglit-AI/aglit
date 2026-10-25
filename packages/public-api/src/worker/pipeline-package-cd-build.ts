import type { KVNamespace } from '@cloudflare/workers-types';
import type { Context } from 'hono';
import type { components } from '@aglit-ai/types/generated/public-api-types';
import { packageCdBuildKey, packageCdRecoveryKey, parsePackageCdBuildRequest, parsePackageCdRecoveryRequest, parsePackageCdReport } from '../../../pipeline-app/src/package-cd-report.cjs';

type Change = components['schemas']['PipelinePackageCdBuildChange'];
type Target = components['schemas']['PipelinePackageCdTarget'];
const storage = (c: Context) => (c.env as {SCOPED_REMOTE_DEVICES?: KVNamespace}).SCOPED_REMOTE_DEVICES;

async function readChange(request: Request): Promise<Change> {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get('content-type') || '')) throw Error('Invalid build intent');
  const reader = request.body?.getReader(); if (!reader) throw Error('Invalid build intent');
  const chunks: Uint8Array[] = []; let length = 0;
  try {
    for (;;) { const next = await reader.read(); if (next.done) break; length += next.value.byteLength; if (length > 2048) throw Error('Invalid build intent'); chunks.push(next.value); }
  } finally { await reader.cancel(); reader.releaseLock(); }
  const bytes = new Uint8Array(length); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  const text = new TextDecoder('utf-8', {fatal: true}).decode(bytes), value = JSON.parse(text) as Change;
  const fields = ['key', 'requestId', 'action', 'targetId', 'sourceCommit', 'stage', 'failedAt', 'buildSourceCommit', ...(Object.hasOwn(value, 'expectedBuildRevision') ? ['expectedBuildRevision'] : [])];
  const properties = [...text.matchAll(/("(?:[^"\\]|\\.)*")\s*:/g)].map(match => JSON.parse(match[1]) as string);
  if (!value || Array.isArray(value) || Object.keys(value).length !== fields.length || Object.keys(value).some(key => !fields.includes(key)) || properties.length !== fields.length || new Set(properties).size !== fields.length || value.key !== 'package-cd:agle') throw Error('Invalid build intent');
  const {key: _key, ...body} = value;
  parsePackageCdBuildRequest(JSON.stringify({...body, requestedAt: new Date().toISOString()}));
  return value;
}

export async function readPackageCdBuilds(kv: KVNamespace, key: string, targets: Target[]) {
  return Promise.all(targets.map(async target => {
    if (key !== 'package-cd:agle' || !target.buildCurrentSource && !target.buildCurrent) return {targetId: target.id, available: false};
    try {
      const request = parsePackageCdBuildRequest(await kv.get(packageCdBuildKey(key, target.id)) ?? 'null');
      if (request && request.targetId !== target.id) throw Error('Invalid build scope');
      return {targetId: target.id, available: true, request};
    } catch { return {targetId: target.id, available: false}; }
  }));
}

/** Parent consolidated middleware requires an operator and session CSRF. */
export async function requestPackageCdBuild(c: Context) {
  if (c.req.header('Origin') !== new URL(c.req.url).origin) return c.json({error: 'Same-origin build required'}, 403);
  if (new URL(c.req.url).search) return c.json({error: 'Invalid build query'}, 400);
  let input: Change;
  try { input = await readChange(c.req.raw); } catch { return c.json({error: 'Invalid build intent'}, 400); }
  const kv = storage(c); if (!kv) return c.json({error: 'Build intent storage unavailable'}, 503);
  try {
    const key = packageCdBuildKey(input.key, input.targetId), previous = parsePackageCdBuildRequest(await kv.get(key) ?? 'null');
    const {key: _key, ...binding} = input;
    const report = parsePackageCdReport(await kv.get(input.key) ?? ''), age = Date.now() - Date.parse(report.reportedAt);
    const target = report.targets.find(target => target.id === input.targetId), source = target?.buildCurrentSource;
    // A stale selector can also remain after a later occurrence actually fails.
    // The failed-occurrence binding is validated below; paused requests still
    // require their exact disabled Build revision. Native admission separately
    // proves predecessor closure before preparing a replacement checkout.
    const heldFailure = target && ['attention', 'build-failed'].includes(target.phase);
    const replaceStale = (input.expectedBuildRevision !== undefined || heldFailure) && input.requestId !== previous?.requestId && target?.buildCurrent?.requestId === previous?.requestId && target?.buildCurrent?.status === 'blocked' && target.buildCurrent.reason === 'stale-state';
    if (previous && !replaceStale) {
      const {requestedAt: _time, ...original} = previous;
      if (previous.requestId !== input.requestId || JSON.stringify(Object.entries(original).sort()) !== JSON.stringify(Object.entries(binding).sort())) return c.json({error: 'Inspect the existing new build before another request'}, 409);
      return c.json({targetId: input.targetId, available: true, request: previous});
    }
    const sourceAge = source ? Date.now() - Date.parse(source.checkedAt) : Infinity;
    const web = target?.id === 'web-app' && target.packageName === '@aglit-ai/web-app' && ['build', 'default'].includes(input.stage);
    const supported = target && (web || target.id !== 'web-app' && ['@aglit-ai/desktop-app', '@aglit-ai/public-api'].includes(target.packageName));
    const stages = JSON.stringify(target?.stages);
    const supportedStages = target?.packageName === '@aglit-ai/desktop-app'
      ? stages === JSON.stringify(['canary', 'verify-canary', 'default', 'verify-production'])
      : stages === JSON.stringify(['default']) || stages === JSON.stringify(['default', 'verify-production']);
    const paused = input.expectedBuildRevision !== undefined && target?.id === 'desktop-mac' && target.phase === 'paused' && target.stage === 'build' && target.gateObservations?.some(gate => gate.stage === 'build' && gate.enabled === false && gate.revision === input.expectedBuildRevision);
    if (age < 0 || age > Math.max(120000, report.intervalSeconds * 3000) || sourceAge < 0 || sourceAge > 120000 ||
        !target || !supported || target.buildCurrent && !replaceStale || !source || source.sourceCommit !== input.buildSourceCommit ||
        (input.expectedBuildRevision !== undefined ? !paused : !['attention', 'build-failed'].includes(target.phase)) || target.sourceCommit !== input.sourceCommit || target.stage !== input.stage || target.failedAt !== input.failedAt ||
        !supportedStages) return c.json({error: 'The source or held occurrence changed; refresh before building'}, 409);
    const retry = parsePackageCdRecoveryRequest(await kv.get(packageCdRecoveryKey(input.key, input.targetId)) ?? 'null');
    // Terminal retries for older occurrences are deliberately reported as
    // history, not attached to the current failure's recovery field.
    const retryStatus = target.recovery?.requestId === retry?.requestId ? target.recovery : target.recordedRecovery;
    const unresolvedRetry = [target.recovery, target.recordedRecovery].some(status => status && (['running', 'deferred'].includes(status.status) || status.reason === 'interrupted'));
    if (unresolvedRetry || retry && (retryStatus?.requestId !== retry.requestId || retryStatus.requestedAt !== retry.requestedAt)) return c.json({error: 'Inspect the outstanding retry before starting a new build'}, 409);
    const request = parsePackageCdBuildRequest(JSON.stringify({...binding, requestedAt: new Date().toISOString()}));
    // Eventual KV writes are selectors only. The original native queue's unique
    // target claim is durable before any checkout, package or publication work.
    await kv.put(key, JSON.stringify(request));
    return c.json({targetId: input.targetId, available: true, request});
  } catch { return c.json({error: 'Build intent storage unavailable; refresh to inspect the saved request'}, 503); }
}
