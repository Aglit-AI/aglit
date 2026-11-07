import { requiresRemoteDevicePairing } from '@aglit-ai/public-api-client/browser-device-identity';
import type { components } from '@aglit-ai/types/generated/public-api-types';
import { GENERATED_PUBLIC_API_ROUTE_SPECS } from '@aglit-ai/public-api-client';
import { createScopedRemoteTransport } from '../../api/scoped-remote-transport';
import { compilePipelineConfig } from '../../../dist/management/pipeline-config.js';
import { proofImageReference, readPipelineProof } from './proof';
import { parseSessionAssetReference } from '@aglit-ai/types';
import { isPipelineDeviceId } from '@aglit-ai/types/pipeline-native-execution';

type Device = components['schemas']['RemotePipelineDevice'];
type Catalog = components['schemas']['RemotePipelineCatalog'];
type Json = Record<string, any>;
export function mountPipelineRemote(root: Document | ShadowRoot = document, authHeaders: () => Record<string, string> = () => ({}), sharedTransport?: ReturnType<typeof createScopedRemoteTransport>) {
const host = window as unknown as { aglitPipelineBrowserStart?: () => void; aglitPipelineRemote?: unknown };

let account: string | null = null, epoch = 0, catalog: Catalog | null = null;
let pendingCatalog: Promise<Catalog> | null = null;
const views = new Map<string, Json>();
const owners = new Map<string, { device: Device; pipeline: Json }>();
const runs = new Map<string, { device: Device; pipeline: Json; run: Json }>();
const attempts = new Map<string, { device: Device; pipeline: Json; run: Json; command: Json }>();
const csrf = () => document.cookie.split(';').map(value => value.trim()).find(value => value.startsWith('aglit_csrf_token='))?.split('=').slice(1).join('=');
const interactiveDevices = new Set<string>();
const pairingRequiredDevices = new Set<string>();
const transport = sharedTransport ?? createScopedRemoteTransport({
  getRemoteUserEmail: () => account,
  getRemotePublicApiAuthHeaders: () => ({ ...authHeaders(), ...(csrf() ? { 'X-Aglit-CSRF': decodeURIComponent(csrf()!) } : {}) }),
  getScopeEpoch: () => epoch,
  canAuthenticateDevice: deviceId => interactiveDevices.has(deviceId) ||
    !pairingRequiredDevices.has(deviceId) && Boolean(
      catalog?.devices.find(device => device.deviceId === deviceId)?.identityFingerprint ||
      !requiresRemoteDevicePairing(deviceId, account)),
  getRegisteredDeviceFingerprint: deviceId =>
    catalog?.devices.find(device => device.deviceId === deviceId)?.identityFingerprint ?? null,
  requestDevicePairingCode: deviceId => {
    if (!interactiveDevices.has(deviceId)) { pairingRequiredDevices.add(deviceId); return Promise.resolve(null); }
    return requestPairingCode(deviceId);
  },
  getAuthorizationEpoch: () => epoch,
  // Standalone pipelines do not hydrate chats or maintain a chat warm-read cache.
  rememberWarmChatRead: () => undefined, warmChatReadInvalidation: () => '0',
  clearWarmChatReads: () => undefined, revokeWarmChatRead: () => undefined,
});
function renderConnectionStatus(failures: string[]) {
  const status = root.querySelector('#pipeline-device-status');
  if (!status) return;
  status.replaceChildren(document.createTextNode(failures.join(' · ')));
  // Console owns verification; its embedded view reuses that encrypted connection.
  if (sharedTransport) return;
  for (const device of catalog?.devices || []) {
    if (!pairingRequiredDevices.has(device.deviceId)) continue;
    const button = document.createElement('button'); button.type = 'button';
    button.textContent = 'Connect ' + device.name;
    button.onclick = async () => {
      if (interactiveDevices.has(device.deviceId)) return;
      button.disabled = true; interactiveDevices.add(device.deviceId);
      try {
        const result = await read<Json>(device);
        if (result.deviceId !== device.deviceId) throw Error('Pipeline device identity mismatch.');
        pairingRequiredDevices.delete(device.deviceId);
        window.dispatchEvent(new CustomEvent('aglit:pipeline-connected'));
      } catch (error) {
        pairingRequiredDevices.add(device.deviceId);
        renderConnectionStatus([device.name + ': ' + (error instanceof Error ? error.message : 'Unable to connect.')]);
      } finally { interactiveDevices.delete(device.deviceId); button.disabled = false; }
    };
    status.append(document.createTextNode(' '), button);
  }
}
let pairingQueue: Promise<unknown> = Promise.resolve();
function requestPairingCode(deviceId: string): Promise<string | null> {
  const pending = pairingQueue.then(() => new Promise<string | null>(resolve => {
    const device = catalog?.devices.find(value => value.deviceId === deviceId);
    if (!device) { resolve(null); return; }
    const dialog = document.createElement('dialog');
    dialog.className = 'pipeline-registration';
    dialog.setAttribute('aria-labelledby', 'pipeline-pairing-title');
    const form = document.createElement('form'); form.method = 'dialog';
    const title = document.createElement('h2'); title.id = 'pipeline-pairing-title';
    title.textContent = 'Connect to ' + (device.name || deviceId);
    const help = document.createElement('p');
    help.textContent = 'Enter the six-digit code shown in Aglit on that computer to verify its identity and view pipelines.';
    const label = document.createElement('label'); label.textContent = 'Computer code';
    const input = document.createElement('input'); input.name = 'code'; input.inputMode = 'numeric';
    input.autocomplete = 'one-time-code'; input.pattern = '[0-9]{6}'; input.maxLength = 6; input.required = true;
    label.append(input);
    const cancel = document.createElement('button'); cancel.type = 'button'; cancel.textContent = 'Cancel';
    const submit = document.createElement('button'); submit.type = 'submit'; submit.textContent = 'Connect';
    let result: string | null = null;
    cancel.onclick = () => dialog.close();
    form.onsubmit = event => { event.preventDefault(); if (form.reportValidity()) { result = input.value; dialog.close(); } };
    dialog.onclose = () => { dialog.remove(); resolve(result); };
    form.append(title, help, label, cancel, submit); dialog.append(form); (root instanceof Document ? root.body : root).append(dialog);
    dialog.showModal(); input.focus();
  }));
  pairingQueue = pending.catch(() => undefined);
  return pending;
}
function assertScope(deviceId: string, expectedEpoch: number) {
  if (epoch !== expectedEpoch || !catalog?.devices.some(device => device.deviceId === deviceId))
    throw Error('Employee access changed. Refresh to inspect the current pipeline state.');
}
function forgetDevice(deviceId: string) {
  if (catalog?.devices.some(device => device.deviceId === deviceId)) {
    epoch++;
    catalog = { ...catalog, devices: catalog.devices.filter(device => device.deviceId !== deviceId) };
  }
  for (const [key, value] of owners) if (value.device.deviceId === deviceId) { owners.delete(key); views.delete(key); }
  for (const [key, value] of runs) if (value.device.deviceId === deviceId) runs.delete(key);
  for (const [key, value] of attempts) if (value.device.deviceId === deviceId) attempts.delete(key);
  window.dispatchEvent(new CustomEvent('aglit:pipeline-access-revoked', { detail: { deviceId } }));
}
async function discover(): Promise<Catalog> {
  if (pendingCatalog) return pendingCatalog;
  const pending = loadCatalog();
  pendingCatalog = pending;
  try { return await pending; }
  finally { if (pendingCatalog === pending) pendingCatalog = null; }
}
async function loadCatalog(): Promise<Catalog> {
  const catalogEpoch = epoch;
  const response = await fetch(GENERATED_PUBLIC_API_ROUTE_SPECS['/users/me/remote-pipeline-devices'].pathTemplate, {
    credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(15000),
    headers: { ...authHeaders(), 'X-Aglit-Remote-Session': '' },
  });
  const result = await response.json();
  if (!response.ok) {
    if (epoch === catalogEpoch && [401, 403].includes(response.status)) {
      const previousDevices = catalog?.devices.map(device => device.deviceId) || [];
      epoch++; account = null; catalog = null;
      owners.clear(); runs.clear(); attempts.clear(); views.clear();
      for (const deviceId of previousDevices)
        window.dispatchEvent(new CustomEvent('aglit:pipeline-access-revoked', { detail: { deviceId } }));
    }
    throw Error(result.message || result.error || 'Unable to read accessible employee devices.');
  }
  if (result.transport !== 'device-encrypted' || typeof result.authenticatedEmail !== 'string' || !Array.isArray(result.devices))
    throw Error('Employee pipeline catalog could not be confirmed.');
  if (epoch !== catalogEpoch) throw Error('Employee access changed while checking the catalog. Refresh to retry.');
  const next = result.authenticatedEmail.trim().toLowerCase(), accountChanged = next !== account;
  const previous = new Set(catalog?.devices.map(device => device.deviceId) || []);
  const authorized = new Set<string>(result.devices.map((device: Device) => device.deviceId));
  if (accountChanged || previous.size !== authorized.size || [...previous].some(deviceId => !authorized.has(deviceId))) epoch++;
  if (accountChanged) { owners.clear(); runs.clear(); attempts.clear(); views.clear(); interactiveDevices.clear(); pairingRequiredDevices.clear(); account = next; }
  catalog = result;
  for (const deviceId of previous) {
    if (!authorized.has(deviceId)) forgetDevice(deviceId);
    else if (accountChanged)
      window.dispatchEvent(new CustomEvent('aglit:pipeline-access-revoked', { detail: { deviceId } }));
  }
  return result;
}
function path(device: Device, suffix = '') {
  const url = new URL(device.apiPath, location.origin);
  if (url.origin !== location.origin || url.pathname !== GENERATED_PUBLIC_API_ROUTE_SPECS['/remote-access/api/pipelines'].pathTemplate ||
      url.searchParams.get('deviceId') !== device.deviceId || url.hash)
    throw Error('Invalid employee pipeline transport.');
  return url.pathname + suffix + url.search;
}
async function read<T>(device: Device, suffix = '', query = '', signal?: AbortSignal): Promise<T> {
  const expectedEpoch = epoch; assertScope(device.deviceId, expectedEpoch);
  try {
    const result = await transport.requestScopedRemoteJson<T>({ deviceId: device.deviceId }, path(device, suffix) + query, 'GET', undefined, { timeoutMs: 30000, signal });
    signal?.throwIfAborted();
    assertScope(device.deviceId, expectedEpoch);
    return result;
  } catch (error) {
    if (!signal?.aborted && epoch === expectedEpoch && (error as { status?: number })?.status === 403) forgetDevice(device.deviceId);
    throw error;
  }
}
async function write<T>(device: Device, suffix: string, body: unknown): Promise<T> {
  const expectedEpoch = epoch; assertScope(device.deviceId, expectedEpoch);
  const result = await transport.requestScopedRemoteJson<T>({ deviceId: device.deviceId }, path(device, suffix), 'POST', body, { timeoutMs: 120000 });
  assertScope(device.deviceId, expectedEpoch);
  return result;
}
const id = (device: Device, pipeline: Json) => 'device:' + device.deviceId + ':' + pipeline.id;

const state = (value: string) => value === 'failed' ? 'blocked' : value === 'interrupted' ? 'unknown' : value === 'pending' ? 'queued' : value === 'skipped' ? 'cancelled' : value;
function attemptError(attempt: Json): string | undefined {
  // Authored capability errors contain no provider body, key, URL credential or
  // command environment. Unknown errors stay generic; actual command logs retain
  // the existing native redaction path.
  const safe = new Set([
    'Native destination admission failed before execution.',
    'No native device authorization is installed for this pipeline. The destination owner must authorize this repository pipeline before it can run there.',
    'Native pipeline source registration no longer matches this employee.',
    'Native pipeline endpoint binding is unavailable. Its owner must authorize the current enrolled source.',
    'Native pipeline package command and platform required.',
    'Native pipeline package source binding is invalid.',
    'Native pipeline source commit is invalid.',
    'Native pipeline command is missing from the frozen package source.',
    'Native pipeline observation reference unavailable.',
    'Native pipeline authorization changed; inspect the original native occurrence.',
    'Native pipeline receipt admission changed.',
    'Native pipeline receipt scope could not be confirmed.',
    'Native pipeline receipt identity changed.',
    'Native pipeline terminal receipt contradicts its actual exit outcome.',
  ]);
  const message = (value: unknown) => typeof value === 'string' && safe.has(value) ? value.slice(0, 2000) : undefined;
  const error = typeof attempt.error === 'string' && attempt.error
    ? message(attempt.error) || 'Command admission failed. Inspect the recorded attempt before retrying.' : undefined;
  const observation = typeof attempt.observationError === 'string' && attempt.observationError
    ? 'Observation error: ' + (message(attempt.observationError) || 'Execution evidence is unavailable. The original work was not replayed.') : undefined;
  return [error, observation].filter(Boolean).join(' · ').slice(0, 2000) || undefined;
}

function taskReference(task: Json) {
  if (task.deviceId !== undefined && !isPipelineDeviceId(task.deviceId)) throw Error('Workflow task device could not be confirmed.');
  const effectiveStatus = typeof task.status === 'string' && task.status ? task.status : 'unknown';
  const nativeStatus = typeof task.nativeStatus === 'string' && task.nativeStatus
    ? task.nativeStatus.slice(0, 128) : effectiveStatus.slice(0, 128);
  const status = ['queued', 'running', 'succeeded', 'failed', 'cancelled'].includes(effectiveStatus)
    ? effectiveStatus : effectiveStatus === 'ready' ? 'queued' : 'unknown';
  return { taskId: task.taskId, runId: task.runId, status, nativeStatus,
    ...(typeof task.employeeId === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(task.employeeId) ? { employeeId: task.employeeId } : {}),
    ...(typeof task.sessionId === 'string' && task.sessionId ? { sessionId: task.sessionId } : {}),
    ...(isPipelineDeviceId(task.deviceId) ? { deviceId: task.deviceId } : {}) };
}
function runnerUnavailable(run?: Json) {
  if (!run || run.historicalOnly) return false;
  const unavailable = new Set(['Required native runner unavailable',
    'Registered employee runner resolution unavailable', 'Original registered employee runner unavailable',
    'Controller operation could not be confirmed; inspect saved execution evidence', 'Agent task runtime unavailable']);
  return (run.commands || []).some((command: Json) => command.status === 'pending' &&
    !command.attempts?.length && (command.admissionNotStarted === true || unavailable.has(command.waitReason)));
}
function project(device: Device, pipeline: Json, run?: Json, expectedEpoch = epoch) {
  assertScope(device.deviceId, expectedEpoch);
  const config = run?.config || pipeline.config;
  let nodes = run?.nodes, configurationError: string | undefined;
  if (!nodes) {
    try { nodes = compilePipelineConfig(config).nodes; }
    catch (error) {
      // A removed/older saved definition must not hide every other pipeline on
      // the device. Keep its row unavailable; never relax config admission.
      nodes = [];
      configurationError = 'Saved pipeline definition is unavailable: ' + (error instanceof Error ? error.message.slice(0, 160) : 'Unsupported configuration');
    }
  }
  const steps = nodes.map((node: Json) => ({ id: node.key, name: node.name,
    ...(node.manualApproval === true ? { manualApproval: true } : {}),
    ...(node.agent ? { agent: node.agent } : { script: node.command }) }));
  const stages = nodes.filter((node: Json) => !node.workflow).map((node: Json) => ({
    id: node.key, name: node.name, branch: node.branch,
    command: steps.find((step: Json) => step.id === node.key),
    workflows: nodes.filter((child: Json) => child.workflow && child.stageId === node.stageId && child.branch === node.branch)
      .map((child: Json) => steps.find((step: Json) => step.id === child.key)),
  }));
  const frozen = run ? { id: run.id, pipelineId: id(device, pipeline), sourceCommit: run.sourceCommit,
    status: run.historicalOnly && run.legacyHistoryComplete !== true ? 'unknown' : runnerUnavailable(run) ? 'blocked' : state(run.status),
    ...(run.historicalOnly ? {historicalOnly: true, legacyHistoryComplete: run.legacyHistoryComplete === true,
      ...(typeof run.nativeRecordedStatus === 'string' ? {nativeRecordedStatus: run.nativeRecordedStatus.slice(0,128)} : {})} : {}),
    createdAt: run.createdAt, startedAt: run.startedAt || null,
    completedAt: run.completedAt || null } : null;
  const savedAttempts = (run?.commands || []).flatMap((command: Json) =>
    command.attempts.map((attempt: Json, index: number) => {
      attempts.set(attempt.id, { device, pipeline, run: run!, command });
      return { id: attempt.id, runId: run!.id, stepId: command.key, attempt: index + 1,
        status: attempt.historicalOnly && attempt.closureConfirmed !== true ? 'unknown' : state(attempt.status),
        closureConfirmed: attempt.closureConfirmed === true,
        ...(attempt.historicalOnly ? {historicalOnly: true,
          ...(typeof attempt.nativeRecordedStatus === 'string' ? {nativeRecordedStatus: attempt.nativeRecordedStatus.slice(0,128)} : {})} : {}),
        exitCode: attempt.exitCode ?? null, signal: attempt.signal ?? null,
        startedAt: attempt.startedAt || null, completedAt: attempt.completedAt || null,
        logRef: attempt.id,
        ...(typeof attempt.resultPreview === 'string' && attempt.resultPreview.length <= 500
          ? { resultPreview: attempt.resultPreview, resultTruncated: attempt.resultTruncated === true } : {}),
        ...(attemptError(attempt) ? { error: attemptError(attempt) } : {}), ...(attempt.task ? { task: taskReference(attempt.task) } : {}) };
    }));
  if (run) runs.set(run.id, { device, pipeline, run });
  return { run: frozen, steps, stages, attempts: savedAttempts, attemptsTruncated: false, configurationError,
    config: { file: pipeline.configPath, sourceCommit: run?.sourceCommit || pipeline.sourceCommit,
      sha256: run?.configRevision || pipeline.configRevision, branch: pipeline.branch || '' } };
}
type RefreshOptions = { signal?: AbortSignal; onProgress?: (value: unknown) => void };
async function waitForRefresh<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let abort!: () => void;
  try {
    return await Promise.race([pending, new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
    })]);
  } finally { signal.removeEventListener('abort', abort); }
}
async function aggregate(options?: RefreshOptions) {
  const controller = new AbortController();
  const signal = options?.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  const timeout = setTimeout(() => controller.abort(new DOMException('Pipeline refresh timed out.', 'TimeoutError')), 20000);
  const initialAccount = account;
  let aggregateEpoch = epoch, accepting = true, catalogReady = false, received = false;
  const failures: string[] = [];
  const snapshot = () => ({ readAt: new Date().toISOString(), pipelines: [...(catalogReady ? views.values() : [])] });
  const check = () => {
    signal.throwIfAborted();
    if (!accepting || epoch !== aggregateEpoch) throw Error('Employee access changed. Refresh to read current pipelines.');
  };
  const publish = () => {
    check();
    renderConnectionStatus(failures);
    if (received) options?.onProgress?.(snapshot());
  };
  const devices = async () => {
    let current: Catalog;
    try { current = await discover(); }
    catch (error) {
      check(); failures.push(error instanceof Error ? error.message : 'Employee devices unavailable.'); publish(); return;
    }
    signal.throwIfAborted();
    if (!accepting) return;
    if (initialAccount !== null && initialAccount !== account) throw Error('Employee access changed. Refresh to read current pipelines.');
    aggregateEpoch = epoch; catalogReady = true; received = true;
    // Retained device results remain unknown until this refresh reads them again.
    for (const [key, view] of views) views.set(key, { ...view, available: false, status: 'unknown', reportedAt: null });
    publish();
    const selectedDeviceId = /^\/p\/([^/]+)\//.exec(location.pathname)?.[1];
    const queue = [...current.devices].sort((a, b) => Number(b.deviceId === selectedDeviceId) - Number(a.deviceId === selectedDeviceId));
    await Promise.all(Array.from({ length: Math.min(3, queue.length) }, async () => {
      while (queue.length && !signal.aborted && accepting && epoch === aggregateEpoch) {
        const device = queue.shift()!;
        try {
          const result = await read<Json>(device, '', '', signal);
          check();
          if (result.deviceId !== device.deviceId || !Array.isArray(result.pipelines)) throw Error('Pipeline device identity mismatch.');
          const present = new Set<string>();
          for (const pipeline of result.pipelines) {
            const key = id(device, pipeline); present.add(key); owners.set(key, { device, pipeline });
            const latest = pipeline.currentRun;
            const projected = project(device, pipeline, latest, aggregateEpoch);
            views.set(key, { definition: { id: key, name: pipeline.name, description: pipeline.packagePath,
              packageName: pipeline.packagePath, steps: projected.steps, stages: projected.stages, config: projected.config, layout: projected.configurationError ? [] : (latest?.config || pipeline.config).stages,
              targetMetadata: latest?.targetMetadata || pipeline.targetMetadata || [] }, runnerId: device.deviceId, targetId: pipeline.id,
              reportKey: 'device-pipeline:' + device.deviceId, status: pipeline.currentRunUnavailable || projected.configurationError ? 'unknown' : projected.run?.status || 'queued',
              ...((pipeline.configurationError || projected.configurationError) ? {configurationError:String(pipeline.configurationError || projected.configurationError).slice(0,2000)} : {}),
              available: !pipeline.currentRunUnavailable && !pipeline.configurationError && !projected.configurationError, reportedAt: pipeline.currentRunUnavailable ? null : new Date().toISOString(), intervalSeconds: 15,
              run: projected.run, attempts: projected.attempts, attemptsTruncated: false,
              controlMode: 'configuration', management: { canManage: result.permissions?.manage === true, sourceCommit: pipeline.sourceCommit,
                gates: pipeline.gates || {}, revision: pipeline.gateRevision || 0,
                ...(pipeline.activeRunId ? {activeRunId:pipeline.activeRunId} : {}), ...(pipeline.lastRunId ? {lastRunId:pipeline.lastRunId} : {}),
                ...(pipeline.pendingSourceCommit ? {pendingSourceCommit:pipeline.pendingSourceCommit} : {}), ...(pipeline.lastRequestId ? {lastRequestId:pipeline.lastRequestId} : {}) },
              target: null, gates: [], recoveries: [], builds: [] });
          }
          for (const [key, owner] of owners) if (owner.device.deviceId === device.deviceId && !present.has(key)) { owners.delete(key); views.delete(key); }
        } catch (error) {
          if (signal.aborted || !accepting || epoch !== aggregateEpoch) return;
          if (!sharedTransport && (error as { status?: number })?.status === 401) pairingRequiredDevices.add(device.deviceId);
          failures.push(device.name + ': ' + (error instanceof Error ? error.message : 'Unavailable'));
          if ((error as { status?: number })?.status === 403) { forgetDevice(device.deviceId); return; }
        }
        publish();
      }
    }));
  };
  try {
    check();
    await waitForRefresh(devices(), signal);
  } catch (error) {
    if (options?.signal?.aborted || epoch !== aggregateEpoch) throw error;
    if (!signal.aborted) throw error;
    failures.push('Refresh timed out. Some pipeline statuses are unavailable. Use Refresh to retry.');
  } finally {
    accepting = false; clearTimeout(timeout); controller.abort();
  }
  if (epoch !== aggregateEpoch) throw Error('Employee access changed. Refresh to read current pipelines.');
  for (const [key, value] of runs) if (!owners.has(id(value.device, value.pipeline))) runs.delete(key);
  for (const [key, value] of attempts) if (!owners.has(id(value.device, value.pipeline))) attempts.delete(key);
  while (runs.size > 256) runs.delete(runs.keys().next().value!);
  while (attempts.size > 2048) attempts.delete(attempts.keys().next().value!);
  renderConnectionStatus(failures);
  if (!received) throw Error(failures.join(' · ') || 'Pipeline response is unavailable.');
  return snapshot();
}
function pageRoutes() {
  return [...owners.values()].map(({ device, pipeline }) => ({
    name: pipeline.name, description: pipeline.packagePath,
    path: '/p/' + encodeURIComponent(device.deviceId) + '/' + encodeURIComponent(pipeline.id),
    aliases: [], pipelineId: id(device, pipeline),
  }));
}
async function api(name: string, body?: unknown, query = '', parameters: Record<string, string> = {}, options?: RefreshOptions) {
  if (name === 'pipelines') return { handled: true, value: await aggregate(options) };
  const selection = new URLSearchParams(query), requestEpoch = epoch;
  if (name === 'proofAsset') {
    const owner = attempts.get(parameters.attemptId);
    const attempt = owner?.command.attempts.find((item: Json) => item.id === parameters.attemptId);
    const reference = parameters.reference;
    if (!owner || owner.run.id !== parameters.runId || !proofImageReference(reference, attempt?.task?.sessionId, attempt?.task?.employeeId))
      throw Error('Workflow evidence scope could not be confirmed.');
    const asset = parseSessionAssetReference(reference);
    if (asset.employeeId && asset.employeeId !== attempt.task.employeeId) throw Error('Workflow evidence owner could not be confirmed.');
    const assetDeviceId = attempt.task.deviceId === undefined ? owner.device.deviceId : attempt.task.deviceId;
    if (!isPipelineDeviceId(assetDeviceId)) throw Error('Workflow evidence device could not be confirmed.');
    assertScope(assetDeviceId, requestEpoch);
    // Re-read the saved return message. The browser cannot authorize arbitrary task files.
    const log = await read<Json>(owner.device, '/' + encodeURIComponent(owner.pipeline.id) + '/runs/' +
      encodeURIComponent(owner.run.id) + '/commands/' + encodeURIComponent(owner.command.key) + '/logs',
      '&attemptId=' + encodeURIComponent(parameters.attemptId));
    const proof = log.result ? readPipelineProof(log.result.message, log.result.truncated) : null;
    if (proof?.sourceCommit !== owner.run.sourceCommit || !proof?.cases.some(item => item.evidence.includes(reference)))
      throw Error('Evidence is absent from this run’s saved report.');
    assertScope(owner.device.deviceId, requestEpoch);
    const response = await transport.requestScopedRemoteRaw({ deviceId: assetDeviceId },
      '/remote-access/api/assets/read?deviceId=' + encodeURIComponent(assetDeviceId), {
        method: 'POST', body: { reference, sessionId: asset.sessionId, employeeId: attempt.task.employeeId }, timeoutMs: 30000,
      }).catch(error => {
        if (epoch === requestEpoch && (error as {status?: number}).status === 403) forgetDevice(assetDeviceId);
        throw error;
      });
    assertScope(assetDeviceId, requestEpoch);
    if (response.status === 403) forgetDevice(assetDeviceId);
    if (!response.ok || !/^image\/(png|jpeg|webp|gif|avif)(;|$)/i.test(response.headers.get('content-type') || '')) {
      await response.body?.cancel();
      throw Error('Screenshot unavailable.');
    }
    const limit = 16 * 1024 * 1024, length = response.headers.get('content-length');
    if (length && /^\d+$/.test(length) && Number(length) > limit) {
      await response.body?.cancel(); throw Error('Screenshot exceeds preview size.');
    }
    if (!response.body) throw Error('Screenshot body is unavailable.');
    const reader = response.body.getReader(), chunks: ArrayBuffer[] = []; let bytes = 0;
    try {
      while (true) {
        assertScope(assetDeviceId, requestEpoch);
        const chunk = await reader.read();
        assertScope(assetDeviceId, requestEpoch);
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > limit) throw Error('Screenshot exceeds preview size.');
        chunks.push(new Uint8Array(chunk.value).buffer);
      }
    } catch (error) { await reader.cancel().catch(() => undefined); throw error; }
    finally { reader.releaseLock(); }
    assertScope(assetDeviceId, requestEpoch);
    return { handled: true, value: new Blob(chunks, { type: response.headers.get('content-type')! }) };
  }
  if (['deviceRun', 'deviceGate', 'deviceRetry'].includes(name)) {
    const owner = owners.get(parameters.pipelineId);
    if (!owner) throw Error('Pipeline owner is unavailable. Refresh before changing it.');
    const prefix = '/' + encodeURIComponent(owner.pipeline.id);
    const suffix = name === 'deviceRun' ? prefix + '/runs'
      : name === 'deviceGate' ? prefix + '/commands/' + encodeURIComponent(parameters.commandId) + '/gate'
      : prefix + '/runs/' + encodeURIComponent(parameters.runId) + '/commands/' + encodeURIComponent(parameters.commandId) + '/retry';
    const value = await write<Json>(owner.device, suffix, body);
    assertScope(owner.device.deviceId, requestEpoch);
    return { handled: true, value };
  }

  if (name === 'runs') {
    const owner = owners.get(selection.get('pipelineId') || '');
    if (!owner) return { handled: false };
    const history = await read<Json>(owner.device, '/' + encodeURIComponent(owner.pipeline.id) + '/runs',
      selection.get('cursor') ? '&before=' + encodeURIComponent(selection.get('cursor')!) : '');
    assertScope(owner.device.deviceId, requestEpoch);
    return { handled: true, value: { pipelineId: id(owner.device, owner.pipeline),
      runs: history.runs.map((run: Json) => project(owner.device, owner.pipeline, run, requestEpoch).run), nextCursor: history.hasMore ? history.nextCursor || null : null } };
  }
  const saved = runs.get(parameters.runId);
  if ((name === 'run' || name === 'logs') && saved) {
    if (name === 'run') {
      const run = await read<Json>(saved.device, '/' + encodeURIComponent(saved.pipeline.id) + '/runs/' + encodeURIComponent(parameters.runId));
      assertScope(saved.device.deviceId, requestEpoch);
      return { handled: true, value: project(saved.device, saved.pipeline, run, requestEpoch) };
    }
    const attempt = attempts.get(parameters.attemptId);
    if (!attempt || attempt.run.id !== parameters.runId) throw Error('Attempt owner could not be confirmed.');
    const log = await read<Json>(saved.device,
      '/' + encodeURIComponent(saved.pipeline.id) + '/runs/' + encodeURIComponent(parameters.runId) +
        '/commands/' + encodeURIComponent(attempt.command.key) + '/logs',
      '&attemptId=' + encodeURIComponent(parameters.attemptId));
    assertScope(saved.device.deviceId, requestEpoch);
    const after = Number(selection.get('after') || 0);
    const result = log.result && typeof log.result.message === 'string' &&
      log.result.message.length <= 49152 && typeof log.result.truncated === 'boolean' &&
      Object.keys(log.result).every(key => key === 'message' || key === 'truncated')
      ? { result: { message: log.result.message, truncated: log.result.truncated } } : {};

    if (log.available !== true) return { handled: true, value: {
      available: false, after, nextCursor: null, complete: false, truncated: false, chunks: [], ...result,
    } };
    const chunks = (log.chunks || []).filter((chunk: Json) => chunk.sequence > after).slice(0, 256);
    const complete = Boolean(log.complete);
    return { handled: true, value: { available: true, after,
      nextCursor: complete ? null : (chunks.at(-1)?.sequence || after),
      complete, truncated: Boolean(log.truncated), chunks, ...result } };
  }
  return { handled: false };
}
function setupRegistration() {
  const button = root.querySelector('#new-pipeline') as HTMLButtonElement | null;
  if (!button) return;
  const dialog = document.createElement('dialog'); dialog.className = 'pipeline-registration';
  const form = document.createElement('form');
  const heading = document.createElement('h2'); heading.textContent = 'New Pipeline';
  const employee = document.createElement('select'); employee.required = true;
  const repository = document.createElement('input'); repository.required = true; repository.placeholder = 'git@github.com:organization/repository.git'; repository.autocomplete = 'off';
  const branch = document.createElement('input'); branch.placeholder = 'Repository default branch'; branch.autocomplete = 'off';
  const hint = document.createElement('p'); hint.textContent = 'Use an SSH Git URL. The selected device uses its existing Git credentials and discovers package .aglit/pipelines.yaml files.';
  const status = document.createElement('p'); status.setAttribute('role', 'status');
  const submit = document.createElement('button'); submit.type = 'submit'; submit.textContent = 'Create Pipeline';
  const cancel = document.createElement('button'); cancel.type = 'button'; cancel.textContent = 'Cancel'; cancel.onclick = () => dialog.close();
  const field = (text: string, control: HTMLElement) => { const label = document.createElement('label'); label.append(text, control); return label; };
  form.append(heading, field('Employee device', employee), field('Git repository', repository), field('Branch (optional)', branch), hint, status, cancel, submit);
  dialog.append(form); (root instanceof Document ? root.body : root).append(dialog);
  let busy = false, selectionRevision = 0, dialogRevision = 0;
  let permission: { deviceId: string; epoch: number; revision: number } | null = null;
  const check = async (preserveStatus = false) => {
    const revision = ++selectionRevision, checkedEpoch = epoch, deviceId = employee.value;
    permission = null; submit.disabled = true;
    if (!preserveStatus) status.textContent = 'Checking device access…';
    const device = catalog?.devices.find(value => value.deviceId === deviceId);
    if (!device || !dialog.open || busy) return;
    try {
      const result = await read<Json>(device);
      assertScope(device.deviceId, checkedEpoch);
      if (revision !== selectionRevision || employee.value !== device.deviceId || !dialog.open || busy) return;
      if (result.permissions?.manage !== true) {
        status.textContent = 'You can view pipelines on this device. Its owner must register repositories.';
        return;
      }
      permission = { deviceId, epoch: checkedEpoch, revision };
      submit.disabled = false;
      if (!preserveStatus) status.textContent = '';
    } catch (error) {
      if (revision === selectionRevision && employee.value === deviceId && dialog.open && !busy)
        status.textContent = error instanceof Error ? error.message : 'Device unavailable.';
    }
  };
  employee.onchange = () => { if (!busy) void check(); };
  dialog.addEventListener('close', () => { dialogRevision++; selectionRevision++; permission = null; submit.disabled = true; });
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  window.addEventListener('aglit:pipeline-access-revoked', () => {
    selectionRevision++; permission = null; submit.disabled = true;
    if (dialog.open && !busy) status.textContent = 'Employee access changed. Select an available device to retry.';
  });
  button.onclick = async () => {
    if (busy) return;
    dialog.showModal(); submit.disabled = true; permission = null;
    const revision = ++dialogRevision; selectionRevision++;
    status.textContent = 'Loading employee devices…'; employee.replaceChildren();
    try {
      const result = await discover();
      if (!dialog.open || revision !== dialogRevision) return;
      for (const device of result.devices) { const option = document.createElement('option'); option.value = device.deviceId; option.textContent = device.name + (device.platform ? ' · ' + device.platform : ''); employee.append(option); }
      if (!result.devices.length) { status.textContent = 'No employee devices are available to your account.'; return; }
      await check();
    } catch (error) { if (dialog.open && revision === dialogRevision) status.textContent = error instanceof Error ? error.message : 'Unable to load devices.'; }
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (busy || submit.disabled || !permission || permission.deviceId !== employee.value ||
        permission.epoch !== epoch || permission.revision !== selectionRevision) return;
    const selectedDeviceId = employee.value;
    const body = { repositoryUrl: repository.value.trim(), ...(branch.value.trim() ? { branch: branch.value.trim() } : {}) };
    busy = true; permission = null; selectionRevision++;
    submit.disabled = true; cancel.disabled = true; employee.disabled = true; repository.disabled = true; branch.disabled = true;
    status.textContent = 'Checking current device access…';
    try {
      // A dialog may stay open indefinitely. Re-read both catalog authorization and
      // canonical management permission immediately before the explicit mutation.
      const current = await discover();
      const device = current.devices.find(value => value.deviceId === selectedDeviceId);
      if (!device) throw Error('The selected employee device is no longer available to your account.');
      const operationEpoch = epoch, result = await read<Json>(device);
      assertScope(device.deviceId, operationEpoch);
      if (result.permissions?.manage !== true) throw Error('Pipeline management permission is no longer available on this device.');
      if (employee.value !== selectedDeviceId || !dialog.open) throw Error('The selected device changed. Select it again before creating a pipeline.');
      status.textContent = 'Registering repository and discovering pipelines…';
      const saved = await write<Json>(device, '/repositories', body);
      assertScope(device.deviceId, operationEpoch);
      const errors = saved.configurationErrors || [];
      if (errors.length) status.textContent = errors.map((error: Json) => error.message || error.error || String(error)).join(' · ');
      else if (!saved.pipelineIds?.length) status.textContent = 'Repository registered. Add a package .aglit/pipelines.yaml file and push it to the tracked branch.';
      else dialog.close();
      window.dispatchEvent(new Event('aglit:pipelines-changed'));
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : 'Registration failed. Check the saved repository before retrying.';
    } finally {
      busy = false; cancel.disabled = false; employee.disabled = false; repository.disabled = false; branch.disabled = false;
      // Do not resurrect the permission from before a potentially 120-second
      // operation. Keep Create disabled until this selection is revalidated.
      submit.disabled = true;
      if (dialog.open) {
        try { await discover(); await check(true); }
        catch (error) { status.textContent = error instanceof Error ? error.message : 'Refresh device access before retrying.'; }
      }
    }
  };
}
const remote = { api, pageRoutes };
host.aglitPipelineRemote = remote;
setupRegistration();
return { remote: { api, pageRoutes }, dispose: () => {
  epoch++; account = null; catalog = null;
  views.clear(); owners.clear(); runs.clear(); attempts.clear();
  for (const dialog of root.querySelectorAll('dialog')) (dialog as HTMLDialogElement).close();
  if (host.aglitPipelineRemote === remote) delete host.aglitPipelineRemote;
} };
}
