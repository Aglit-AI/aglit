import { randomUUID } from 'node:crypto';
import { access } from 'node:fs/promises';
import { Worker } from 'node:worker_threads';
import type { FleetOperationsHealth, FleetOperationsMetric, OperationsFeatureEvent } from '@aglit-ai/types';
import { getPublicApiBaseUrl } from '../../config/remote-config';

const { operationsDbPath, runOperationsDb } = require('./operations-health-db.cjs') as {
  operationsDbPath: string;
  runOperationsDb: (filename: string, command: string, payload: unknown) => unknown;
};
type Environment = 'Dev' | 'Staging';
type Outcome = 'healthy' | 'unhealthy' | 'http_error' | 'network_error' | 'timeout';
type Event = {
  id: string;
  category: 'service' | 'feature' | 'tool';
  environment: Environment;
  operation: string;
  at: number;
  duration_ms: number;
  outcome: Outcome;
  status?: number;
  variant?: string;
};

let enabled: { until: number; value: Promise<boolean> } | undefined;
function recorderEnabled() {
  if (!enabled || enabled.until <= Date.now()) {
    enabled = { until: Date.now() + 30_000, value: access(operationsDbPath).then(() => true, () => false) };
  }
  return enabled.value;
}

function environment(): Environment | undefined {
  let origin: string;
  try {
    origin = new URL(getPublicApiBaseUrl()).origin;
  } catch {
    return undefined;
  }
  if (origin === 'https://dev.aglit.ai') return 'Dev';
  if (origin === 'https://staging.aglit.ai') return 'Staging';
  return undefined;
}

function query<T>(command: 'read' | 'write', payload?: { events?: Event[]; metric?: FleetOperationsMetric }): Promise<T> {
  const source = 'const {parentPort,workerData}=require("node:worker_threads");' +
    'parentPort.postMessage((' + runOperationsDb.toString() + ')(workerData.path,workerData.command,workerData.payload));';
  const worker = new Worker(source, { eval: true, workerData: { path: operationsDbPath, command, payload } });
  return new Promise((resolve, reject) => {
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', code => reject(new Error('OpEx SQLite worker exited with status ' + code)));
  });
}

let timer: ReturnType<typeof setTimeout> | undefined;
let pending: Event[] = [];
let flushing = false;
function scheduleFlush() {
  if (timer || flushing || !pending.length) return;
  timer = setTimeout(async () => {
    timer = undefined;
    flushing = true;
    const events = pending.splice(0, 256);
    try { await query('write', { events }); }
    catch { /* Recordings are best effort. Never add a retry backlog to a high-load runtime. */ }
    finally {
      flushing = false;
      scheduleFlush();
    }
  }, 5000);
  timer.unref();
}

async function enqueue(row: Event) {
  if (!(await recorderEnabled()) || pending.length >= 512) return;
  pending.push(row);
  scheduleFlush();
}

const lastDeviceSample = new Map<Environment, number>();
export async function recordOperationsDeviceProbe(environment: Environment, at: number, durationMs: number, outcome: Outcome, status?: number) {
  if (at - (lastDeviceSample.get(environment) ?? 0) < 60_000) return;
  lastDeviceSample.set(environment, at);
  await enqueue({ id: randomUUID(), category: 'service', operation: 'Signed device route', environment,
    at, duration_ms: durationMs, outcome, status });
}

export async function recordOperationsTool(toolId: string, action: string | undefined, duration: number, isError: boolean) {
  const target = environment();
  if (!target) return;
  await enqueue({
    id: randomUUID(), category: 'tool', environment: target,
    operation: toolId, variant: action,
    at: Date.now(), duration_ms: Math.max(0, Math.min(86_400_000, Math.round(duration))),
    outcome: isError ? 'unhealthy' : 'healthy',
  });
}

let accepted = { until: 0, count: 0 };
export async function recordOperationsFeatures(events: OperationsFeatureEvent[]) {
  const target = environment();
  if (!target || !(await recorderEnabled())) return;
  // Age and duration use the renderer's monotonic clock; the receiver supplies the wall clock.
  const now = Date.now();
  if (now >= accepted.until) accepted = { until: now + 60_000, count: 0 };
  if (accepted.count + events.length > 1024) throw new Error('OpEx recording limit reached');
  accepted.count += events.length;
  await query('write', { events: events.map(({ age_ms, ...event }) => ({
    ...event, at: now - (age_ms ?? 0), category: 'feature', environment: target,
    outcome: event.status && event.outcome === 'unhealthy' ? 'http_error' : event.outcome,
  })) });
}

export async function readOperationsHealth(metric?: FleetOperationsMetric): Promise<FleetOperationsHealth> {
  if (!environment() || !(await recorderEnabled())) {
    return { observed_at: Date.now(), services: [], hosts: [], ...(metric ? { series: [] } : {}) };
  }
  return query<FleetOperationsHealth>('read', { metric });
}
