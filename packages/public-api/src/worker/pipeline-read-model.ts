import type { KVNamespace } from '@cloudflare/workers-types';
import type { components } from '@aglit-ai/types/generated/public-api-types';
import {
  packageCdReportSources, packageCdRunner, parsePackageCdReport, parsePackageCdRunnerReport,
  packageCdGateKey, packageCdGateStages, parsePackageCdGate,
  parsePipelineCurrent, parsePipelineRunPacket, parsePipelineRunIndex, parsePipelineLogPacket,
  pipelineCurrentKey, pipelineRunKey, pipelineRunIndexKey, pipelineLogKey,
} from '../../../pipeline-app/src/package-cd-report.cjs';
import { pipelinePageRoutes } from './pipeline-catalog';
import { pipelineTargetMetadata } from './pipeline-target-metadata';
import { readPackageCdRecoveries } from './pipeline-package-cd-recovery';
import { readPackageCdBuilds } from './pipeline-package-cd-build';

type Schemas = components['schemas'];
type Target = Schemas['PipelinePackageCdTarget'];
type RunPacket = ReturnType<typeof parsePipelineRunPacket>;
type Runner = 'agle' | 'eglit';
/** Registered display scopes, never command dispatch or an authorization grant. */
const registeredTargets = {
  agle: { 'public-api': '@aglit-ai/public-api', 'web-app': '@aglit-ai/web-app', 'model-proxy': '@aglit-ai/model-proxy-service',
    'mobile-ios': '@aglit-ai/mobile-app', 'mobile-android': '@aglit-ai/mobile-app', 'desktop-mac': '@aglit-ai/desktop-app', 'host-mac': '@aglit-ai/host-app' },
  eglit: packageCdRunner.targets,
} as const;
const targetPattern = /^[a-z0-9][a-z0-9-]{0,63}$/;
export function pipelineScope(pipelineId: string): {runnerId: Runner; targetId: string} {
  const parts = pipelineId.split(':');
  if (parts.length !== 2 || !['agle', 'eglit'].includes(parts[0]) || !targetPattern.test(parts[1])) throw Error('Invalid pipeline scope');
  const runnerId = parts[0] as Runner, targetId = parts[1];
  if (runnerId === 'eglit' && !Object.hasOwn(packageCdRunner.targets, targetId)) throw Error('Invalid pipeline scope');
  return {runnerId, targetId};
}
async function packetFor(kv: KVNamespace, runId: string): Promise<RunPacket | null> {
  const text = await kv.get(pipelineRunKey(runId));
  if (text === null) return null;
  const packet = parsePipelineRunPacket(text);
  if (packet.execution.run.id !== runId || packet.execution.run.pipelineId !== packet.runnerId + ':' + packet.targetId) throw Error('Invalid run binding');
  pipelineScope(packet.execution.run.pipelineId);
  return packet;
}
function phaseStatus(target: Target | undefined): Schemas['PipelineRunStatus'] {
  if (!target) return 'unknown';
  if (target.phase === 'attention' || target.phase === 'build-failed') return 'blocked';
  if (target.phase === 'building' || target.phase === 'deploying') return 'running';
  if (target.phase === 'paused') return 'paused';
  if (target.phase === 'idle') return 'succeeded';
  if (target.phase === 'ready' || target.phase === 'waiting') return 'queued';
  return 'unknown';
}
/** One read projection for current reports and native UUID executions. No fabricated attempts or exits. */
export async function readPipelineModel(kv: KVNamespace): Promise<Schemas['PipelineReadModel']> {
  const readAt = new Date().toISOString();
  const groups = await Promise.all(packageCdReportSources.map(async source => {
    const runnerId: Runner = source.key === packageCdRunner.key ? 'eglit' : 'agle';
    let report: Schemas['PipelinePackageCdReport'] | null = null;
    try { const text = await kv.get(source.key); if (text !== null) report = runnerId === 'eglit' ? parsePackageCdRunnerReport(text) : parsePackageCdReport(text); } catch { /* unavailable report is explicit */ }
    const targets = new Map<string, {packageName: string; target?: Target}>(Object.entries(registeredTargets[runnerId]).map(([id, packageName]) => [id, {packageName}]));
    for (const target of report?.targets ?? []) targets.set(target.id, {packageName: target.packageName, target});
    const recoveries = report ? await readPackageCdRecoveries(kv, source.key, report.targets) : [];
    const builds = report ? await readPackageCdBuilds(kv, source.key, report.targets) : [];
    return Promise.all([...targets].map(async ([targetId, {packageName, target}]): Promise<Schemas['PipelineView']> => {
      const id = runnerId + ':' + targetId;
      let packet: RunPacket | null = null;
      try {
        const text = await kv.get(pipelineCurrentKey(id));
        if (text !== null) {
          const current = parsePipelineCurrent(JSON.parse(text));
          if (current.runnerId !== runnerId || current.targetId !== targetId) throw Error('Invalid current binding');
          packet = await packetFor(kv, current.runId);
          if (!packet || packet.runnerId !== runnerId || packet.targetId !== targetId || packet.execution.run.createdAt !== current.createdAt || packet.updatedAt !== current.updatedAt || !target || packet.execution.run.sourceCommit !== target.sourceCommit || ['startedAt', 'completedAt', 'failedAt'].some(field => { const value = target?.[field as 'startedAt' | 'completedAt' | 'failedAt']; return value !== undefined && Date.parse(value) > Date.parse(packet!.updatedAt); })) packet = null;
        }
      } catch { packet = null; }
      const age = report ? Date.now() - Date.parse(report.reportedAt) : Infinity;
      const fresh = Boolean(report && age >= 0 && age <= Math.max(180000, report.intervalSeconds * 3000));
      // Registered Windows gates control future progression even when its runner is offline.
      const gateStages = runnerId === packageCdRunner.id && Object.hasOwn(packageCdRunner.targets, targetId)
        ? packageCdRunner.stages : target ? packageCdGateStages(target) : [];
      const gates = await Promise.all(gateStages.map(async stage => {
        try { return {targetId, stage, available: true, value: parsePackageCdGate(await kv.get(packageCdGateKey(source.key, targetId, stage)))}; }
        catch { return {targetId, stage, available: false}; }
      }));
      const page = pipelinePageRoutes.find(value => value.packageName === packageName);
      return {definition: {id, name: targetId, description: page?.description ?? '', packageName, steps: packet?.execution.steps ?? [], ...(packet?.execution.stages ? {stages:packet.execution.stages} : {}), ...(packet?.execution.config ? {config:packet.execution.config} : {}), targetMetadata: packet?.execution.stages ? [
          ...pipelineTargetMetadata(packageName, targetId, packet.execution.run.sourceCommit).filter(item=>item.stageId==='source'),
          ...packet.execution.stages.flatMap(stage=>stage.url||stage.text ? [{stageId:stage.id,label:stage.name,text:stage.text??stage.url!,...(stage.url?{url:stage.url}:{})}] : []),
        ] : pipelineTargetMetadata(packageName, targetId, packet?.execution.run.sourceCommit ?? target?.sourceCommit)},
        runnerId, targetId, reportKey: source.key, available: Boolean(target), reportedAt: report?.reportedAt ?? null, intervalSeconds: report?.intervalSeconds ?? null,
        status: fresh ? packet?.execution.run.status ?? phaseStatus(target) : 'unknown', run: packet?.execution.run ?? null, attempts: packet?.execution.attempts ?? [], attemptsTruncated: packet?.execution.attemptsTruncated ?? false, target: target ?? null,
        gates, recoveries: recoveries.filter(value => value.targetId === targetId), builds: builds.filter(value => value.targetId === targetId)};
    }));
  }));
  return {readAt, pipelines: groups.flat()};
}
export async function readPipelineRuns(kv: KVNamespace, pipelineId: string, cursor?: string, limit = 25): Promise<Schemas['PipelineRunList']> {
  pipelineScope(pipelineId);
  const page = await kv.list({prefix: 'pipeline-run-index:' + pipelineId + ':', limit, ...(cursor ? {cursor} : {})});
  const rows = await Promise.all(page.keys.map(async key => {
    try {
      const value = key.metadata ?? JSON.parse(await kv.get(key.name) ?? 'null'), index = parsePipelineRunIndex(value);
      if (index.pipelineId !== pipelineId) return null;
      const packet = await packetFor(kv, index.runId);
      if (!packet || packet.execution.run.pipelineId !== pipelineId || pipelineRunIndexKey(packet.execution.run) !== key.name || packet.execution.run.sourceCommit !== index.sourceCommit || packet.execution.run.createdAt !== index.createdAt) return null;
      return packet.execution.run;
    } catch { return null; }
  }));
  return {pipelineId, runs: rows.filter((value): value is NonNullable<typeof value> => value !== null), nextCursor: page.list_complete ? null : page.cursor ?? null};
}
export async function readPipelineRun(kv: KVNamespace, runId: string): Promise<Schemas['PipelineRunDetail'] | null> {
  const packet = await packetFor(kv, runId);
  return packet ? {run: packet.execution.run, steps: packet.execution.steps, ...(packet.execution.stages ? {stages:packet.execution.stages} : {}), ...(packet.execution.config ? {config:packet.execution.config} : {}), attempts: packet.execution.attempts, attemptsTruncated: packet.execution.attemptsTruncated} : null;
}
export async function readPipelineLogs(kv: KVNamespace, runId: string, attemptId: string, after: number): Promise<Schemas['PipelineLogRead']> {
  const unavailable: Schemas['PipelineLogRead'] = {available: false, after, nextCursor: null, complete: false, truncated: false, chunks: []};
  const run = await packetFor(kv, runId), attempt = run?.execution.attempts.find(value => value.id === attemptId);
  if (!run || !attempt || attempt.logRef !== attemptId) return unavailable;
  const text = await kv.get(pipelineLogKey(runId, attemptId));
  if (text === null) return unavailable;
  const packet = parsePipelineLogPacket(text);
  if (packet.runnerId !== run.runnerId || packet.targetId !== run.targetId || packet.runId !== runId || packet.stepAttemptId !== attemptId || packet.sourceCommit !== run.execution.run.sourceCommit) return unavailable;
  const chunks = packet.chunks.filter(chunk => chunk.sequence > after);
  return {available: true, after, nextCursor: chunks.length ? chunks[chunks.length - 1].sequence : null, complete: packet.complete, truncated: packet.truncated || Boolean(packet.chunks.length && packet.chunks[0].sequence > after + 1), chunks};
}
/** Same target's worker serializes publications. KV reads/writes are eventually consistent, not a CAS. */
export async function publishPipelineRun(kv: KVNamespace, packet: RunPacket) {
  const run = packet.execution.run, id = packet.runnerId + ':' + packet.targetId;
  if (run.pipelineId !== id) throw Error('Invalid run binding');
  pipelineScope(id);
  const existingText = await kv.get(pipelineCurrentKey(id));
  if (existingText !== null) {
    const previous = parsePipelineCurrent(JSON.parse(existingText));
    if (previous.runnerId !== packet.runnerId || previous.targetId !== packet.targetId || Date.parse(previous.createdAt) > Date.parse(run.createdAt) || previous.createdAt === run.createdAt && previous.runId !== run.id || previous.runId === run.id && (previous.createdAt !== run.createdAt || Date.parse(previous.updatedAt) > Date.parse(packet.updatedAt))) throw Error('Stale run publication');
  }
  const oldRun = await packetFor(kv, run.id);
  if (oldRun && (oldRun.runnerId !== packet.runnerId || oldRun.targetId !== packet.targetId || oldRun.execution.run.sourceCommit !== run.sourceCommit || oldRun.execution.run.createdAt !== run.createdAt || JSON.stringify(oldRun.execution.steps) !== JSON.stringify(packet.execution.steps) || Date.parse(oldRun.updatedAt) > Date.parse(packet.updatedAt))) throw Error('Changed run binding');
  if (oldRun) {
    const next = new Map(packet.execution.attempts.map(attempt => [attempt.id, attempt]));
    if (oldRun.execution.attemptsTruncated && !packet.execution.attemptsTruncated) throw Error('Changed attempt retention');
    for (const previous of oldRun.execution.attempts) {
      const value = next.get(previous.id);
      if (!value) { if (!packet.execution.attemptsTruncated) throw Error('Removed attempt'); continue; }
      if (value.runId !== previous.runId || value.stepId !== previous.stepId || value.attempt !== previous.attempt || previous.startedAt !== null && value.startedAt !== previous.startedAt || previous.logRef !== null && value.logRef !== previous.logRef ||
          ['succeeded', 'blocked', 'cancelled'].includes(previous.status) && (value.status !== previous.status || value.exitCode !== previous.exitCode || value.signal !== previous.signal || value.completedAt !== previous.completedAt)) throw Error('Changed attempt binding');
    }
  }
  const index = parsePipelineRunIndex({version: 1, pipelineId: id, runId: run.id, sourceCommit: run.sourceCommit, createdAt: run.createdAt, startedAt: run.startedAt, updatedAt: packet.updatedAt});
  const current = parsePipelineCurrent({version: 1, runnerId: packet.runnerId, targetId: packet.targetId, runId: run.id, createdAt: run.createdAt, updatedAt: packet.updatedAt});
  await kv.put(pipelineRunKey(run.id), JSON.stringify(packet));
  await kv.put(pipelineRunIndexKey(run), JSON.stringify(index), {metadata: index});
  await kv.put(pipelineCurrentKey(id), JSON.stringify(current));
}
export async function publishPipelineLogs(kv: KVNamespace, packet: ReturnType<typeof parsePipelineLogPacket>) {
  const run = await packetFor(kv, packet.runId), attempt = run?.execution.attempts.find(value => value.id === packet.stepAttemptId);
  if (!run || run.runnerId !== packet.runnerId || run.targetId !== packet.targetId || run.execution.run.sourceCommit !== packet.sourceCommit || !attempt || attempt.logRef !== packet.stepAttemptId) throw Error('Unknown log binding');
  const key = pipelineLogKey(packet.runId, packet.stepAttemptId), previousText = await kv.get(key);
  if (previousText !== null) {
    const previous = parsePipelineLogPacket(previousText);
    if (previous.runnerId !== packet.runnerId || previous.targetId !== packet.targetId || previous.sourceCommit !== packet.sourceCommit || Date.parse(previous.updatedAt) > Date.parse(packet.updatedAt) || previous.complete && !packet.complete || previous.truncated && !packet.truncated || (previous.chunks.at(-1)?.sequence ?? -1) > (packet.chunks.at(-1)?.sequence ?? -1)) throw Error('Stale log publication');
    for (const old of previous.chunks) { const overlap = packet.chunks.find(chunk => chunk.sequence === old.sequence); if (overlap && (overlap.stream !== old.stream || overlap.text !== old.text) || !overlap && !packet.truncated) throw Error('Changed log chunk'); }
  }
  await kv.put(key, JSON.stringify(packet));
}

