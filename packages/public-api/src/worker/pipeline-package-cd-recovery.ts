import type { KVNamespace } from '@cloudflare/workers-types';
import type { Context } from 'hono';
import {
  packageCdReportSources, packageCdRunner, packageCdRecoveryKey,
  parsePackageCdReport, parsePackageCdRecoveryRequest,
} from '../../../pipeline-app/src/package-cd-report.cjs';
import type { components } from '@aglit-ai/types/generated/public-api-types';

type RecoveryChange = components['schemas']['PipelinePackageCdRecoveryChange'];
type Target = components['schemas']['PipelinePackageCdTarget'];
const storage = (c: Context) => (c.env as {SCOPED_REMOTE_DEVICES?: KVNamespace}).SCOPED_REMOTE_DEVICES;
const sameFailure = (request: {sourceCommit: string; stage: string; failedAt: string}, target: {sourceCommit?: string; stage?: string; failedAt?: string}) =>
  request.sourceCommit === target.sourceCommit && request.stage === target.stage && request.failedAt === target.failedAt;

/** Bounded flat operator input; duplicate keys cannot hide behind JSON.parse. */
async function readChange(request: Request): Promise<RecoveryChange> {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get('content-type') || '')) throw Error('Invalid recovery request');
  const reader = request.body?.getReader();
  if (!reader) throw Error('Invalid recovery request');
  const chunks: Uint8Array[] = []; let length = 0;
  try {
    for (;;) {
      const value = await reader.read(); if (value.done) break;
      length += value.value.byteLength; if (length > 2048) throw Error('Invalid recovery request');
      chunks.push(value.value);
    }
  } finally { await reader.cancel(); reader.releaseLock(); }
  const bytes = new Uint8Array(length); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  const text = new TextDecoder('utf-8', {fatal: true}).decode(bytes);
  const value = JSON.parse(text) as RecoveryChange;
  const fields = ['key', 'requestId', 'action', 'targetId', 'sourceCommit', 'stage', 'failedAt'];
  if (!value || Array.isArray(value) || Object.keys(value).length !== fields.length || Object.keys(value).some(key => !fields.includes(key)) ||
      fields.some(key => (value as unknown as Record<string, unknown>)[key] === undefined)) throw Error('Invalid recovery request');
  const keys = [...text.matchAll(/("(?:[^"\\]|\\.)*")\s*:/g)].map(match => JSON.parse(match[1]) as string);
  if (keys.length !== fields.length || new Set(keys).size !== fields.length || !packageCdReportSources.some(source => source.key === value.key)) throw Error('Invalid recovery request');
  const {key: _key, ...body} = value;
  parsePackageCdRecoveryRequest(JSON.stringify({...body, requestedAt: new Date().toISOString()}));
  return value;
}

export async function readPackageCdRecoveries(kv: KVNamespace, key: string, targets: Target[]) {
  return Promise.all(targets.map(async target => {
    if (!target.recoverySupported && !target.recovery) return {targetId: target.id, available: false};
    try {
      const request = parsePackageCdRecoveryRequest(await kv.get(packageCdRecoveryKey(key, target.id)) ?? 'null');
      if (request && request.targetId !== target.id) throw Error('Invalid recovery scope');
      return {targetId: target.id, available: true, request};
    } catch { return {targetId: target.id, available: false}; }
  }));
}

/** Parent middleware supplies operator authentication and session CSRF. */
export async function requestPackageCdRecovery(c: Context) {
  if (c.req.header('Origin') !== new URL(c.req.url).origin) return c.json({error: 'Same-origin retry required'}, 403);
  if (new URL(c.req.url).search) return c.json({error: 'Invalid retry query'}, 400);
  let input: RecoveryChange;
  try { input = await readChange(c.req.raw); }
  catch { return c.json({error: 'Invalid retry request'}, 400); }
  const kv = storage(c);
  if (!kv) return c.json({error: 'Retry storage unavailable'}, 503);
  try {
    const key = packageCdRecoveryKey(input.key, input.targetId);
    const previous = parsePackageCdRecoveryRequest(await kv.get(key) ?? 'null');
    const {key: _key, ...binding} = input;
    if (previous?.requestId === input.requestId) {
      const {requestedAt: _time, ...original} = previous;
      if (JSON.stringify(Object.entries(original).sort()) !== JSON.stringify(Object.entries(binding).sort())) return c.json({error: 'Retry request ID already belongs to another selection'}, 409);
      return c.json({targetId: input.targetId, available: true, request: previous});
    }
    const report = parsePackageCdReport(await kv.get(input.key) ?? '');
    const age = Date.now() - Date.parse(report.reportedAt);
    const target = report.targets.find(target => target.id === input.targetId);
    if (age < 0 || age > Math.max(120000, report.intervalSeconds * 3000) || !target?.recoverySupported || target.recoveryVersion !== 2 ||
        target.buildCurrent && ['preparing','blocked'].includes(target.buildCurrent.status) || !['attention', 'build-failed'].includes(target.phase) || !sameFailure(input, target) || target.completedStages.includes(input.stage) ||
        input.stage !== 'build' && !target.stages?.includes(input.stage)) return c.json({error: 'The original runner or failed selection changed; refresh before retrying'}, 409);
    const previousOutcome = previous && (target.recovery?.requestId === previous.requestId ? target.recovery : target.recordedRecovery);
    if (previous && (sameFailure(previous, input) || previousOutcome?.requestId !== previous.requestId || ['running', 'deferred'].includes(previousOutcome.status) || previousOutcome.reason === 'interrupted')) {
      return c.json({error: 'Inspect the original retry outcome before requesting another'}, 409);
    }
    const request = parsePackageCdRecoveryRequest(JSON.stringify({...binding, requestedAt: new Date().toISOString()}));
    // KV may race. Native unique failure consumption prevents two retries even
    // when concurrent operator writes have not propagated to this Worker.
    await kv.put(key, JSON.stringify(request));
    return c.json({targetId: input.targetId, available: true, request});
  } catch { return c.json({error: 'Retry storage unavailable; refresh to inspect the request'}, 503); }
}

export async function readEglitPackageCdRecovery(c: Context) {
  if (c.get('packageCdRunner' as never) !== packageCdRunner) return c.json({error: 'Queue credential required'}, 401);
  const query = new URL(c.req.url).searchParams, target = query.get('targetId');
  if ([...query.keys()].some(key => key !== 'targetId') || query.getAll('targetId').length !== 1 || !target || !Object.hasOwn(packageCdRunner.targets, target)) return c.json({error: 'Invalid retry scope'}, 400);
  const kv = storage(c);
  if (!kv) return c.json({error: 'Retry storage unavailable'}, 503);
  try {
    const request = parsePackageCdRecoveryRequest(await kv.get(packageCdRecoveryKey(packageCdRunner.key, target)) ?? 'null');
    if (request && request.targetId !== target) throw Error('Invalid retry scope');
    return c.json(request);
  } catch { return c.json({error: 'Retry storage unavailable'}, 503); }
}
