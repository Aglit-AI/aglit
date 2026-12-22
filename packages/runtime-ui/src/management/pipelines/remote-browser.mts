import type { executeTool } from '../../hooks/useToolsAPI';
import type { requestScopedRemoteRaw } from '../../api/scoped-remote-request';
import { compilePipelineConfig, pipelineStages } from '../../../dist/management/pipeline-config.js';
import { proofImageReference, readPipelineProof } from './proof';
import type { PipelineRunnerActivityView } from './contracts';
import { parseSessionAssetReference, buildEmployeeChatPath } from '@aglit-ai/types';
import { resolvePublicAccountOrigin } from '../../config/publicAccountOrigin';
import { isPipelineDeviceId } from '@aglit-ai/types/pipeline-native-execution';
import { extractRemoteDeviceRouteParams } from '../../config/remote-route-paths';
import { isMobileNativeRuntimeView } from '../../api/private-native-runtime';
import { isElectronDesktopContext } from '../../config/electron-desktop-context';
import { getRemoteRuntime } from '../../config/remote-runtime';

type Device = { deviceId: string; employeeId?: string; name: string; platform?: string };
type Catalog = { devices: Device[]; nativeSelf?: { deviceId: string; employeeId: string } };
type Json = Record<string, any>;
export function mountPipelineRemote(root: Document | ShadowRoot, client: { executeTool: typeof executeTool; requestScopedRemoteRaw: typeof requestScopedRemoteRaw; scopeIdentity: () => string; connectionWarning?: (deviceId: string) => string | undefined }, projectScope: { projectId: string; deviceId?: string }) {
const host = window as unknown as { aglitPipelineRemote?: unknown };

const listeners = new AbortController();
let account: string | null = null, epoch = 0, catalog: Catalog | null = null;
let pendingCatalog: Promise<Catalog> | null = null;
const views = new Map<string, Json>();
type Activity = PipelineRunnerActivityView & { ownerKey?: string };
const deviceActivity = new Map<string, Activity[]>();
const owners = new Map<string, { device: Device; pipeline: Json }>();
const runs = new Map<string, { device: Device; pipeline: Json; run: Json }>();
const attempts = new Map<string, { device: Device; pipeline: Json; run: Json; command: Json }>();
function renderConnectionStatus(failures: string[]) {
  const status = root.querySelector('#pipeline-device-status');
  if (!status) return;
  status.textContent = failures.join(' · ');
  if (!failures.length) return;
  const retry = document.createElement('button');
  retry.type = 'button'; retry.textContent = 'Retry';
  retry.onclick = () => {
    retry.disabled = true;
    window.dispatchEvent(new Event('aglit:pipeline-connected'));
  };
  status.append(' ', retry);
}
function assertScope(deviceId: string, expectedEpoch: number) {
  if (epoch !== expectedEpoch || !catalog?.devices.some(device => device.deviceId === deviceId))
    throw Error('Employee access changed. Refresh to inspect the current pipeline state.');
}
function forgetDevice(deviceId: string, invalidateOtherDevices = true) {
  if (catalog?.devices.some(device => device.deviceId === deviceId)) {
    if (invalidateOtherDevices) epoch++;
    catalog = { ...catalog, devices: catalog.devices.filter(device => device.deviceId !== deviceId) };
  }
  deviceActivity.delete(deviceId);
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
  const expectedEpoch = epoch, identity = client.scopeIdentity();
  const signal = AbortSignal.timeout(20000);
  const result = await waitForRefresh(client.executeTool({ toolName: 'p1_employee', args: { action: 'list' },
    persistExecution: false, signal, x_aglit_ai_tool_reason: 'Load pipeline employees' }), signal);
  if (!result.success || result.isError || result.deferred || !result.data || result.data.action !== 'list')
    throw Error(result.error || 'Employee directory unavailable.');
  if (epoch !== expectedEpoch || identity !== client.scopeIdentity()) throw Error('Employee access changed. Refresh to retry.');
  const directory = result.data, devices = new Map<string, Device>();
  for (const entry of [directory.self, directory.manager, ...directory.employees, ...(directory.teammates || [])]) {
    if (entry?.device_id && entry.employee_id && !devices.has(entry.device_id)) {
      devices.set(entry.device_id, { deviceId: entry.device_id, employeeId: entry.employee_id, name: entry.name });
    } else if (isMobileNativeRuntimeView() && entry && 'id' in entry && isPipelineDeviceId(entry.id)) {
      // The native roster knows the registered computer; its installed employee is resolved by that computer.
      devices.set(entry.id, { deviceId: entry.id, name: entry.name });
    }
  }
  // Only the local canonical directory can identify this native bridge's owner.
  // Hosted views and peer computers always retain explicit remote device routing.
  const self = directory.self;
  const nativeSelf = isElectronDesktopContext() && !getRemoteRuntime().enabled &&
    isPipelineDeviceId(self?.device_id) && typeof self?.employee_id === 'string' && self.employee_id
    ? { deviceId: self.device_id, employeeId: self.employee_id } : undefined;
  const next: Catalog = { devices: [...devices.values()].sort((a, b) => a.deviceId.localeCompare(b.deviceId)),
    ...(nativeSelf ? { nativeSelf } : {}) };
  const changed = account !== identity || JSON.stringify(catalog) !== JSON.stringify(next);
  if (changed) {
    epoch++;
    if (account !== identity) { owners.clear(); runs.clear(); attempts.clear(); views.clear(); deviceActivity.clear(); }
    else {
      for (const previous of catalog?.devices ?? []) {
        if (devices.has(previous.deviceId) && devices.get(previous.deviceId)?.employeeId === previous.employeeId) continue;
        forgetDevice(previous.deviceId, false);
      }
    }
  }
  account = identity; catalog = next; return next;
}
function projectDevice(current: Catalog) {
  const selectedId = projectScope.deviceId || current.nativeSelf?.deviceId || extractRemoteDeviceRouteParams(location.pathname)?.deviceId;
  return current.devices.find(device => device.deviceId === selectedId);
}
const projectActions = new Set(['list', 'inspect_repository', 'register_repository']);
async function pipeline<T>(device: Device, action: string, args: Json = {}, signal?: AbortSignal): Promise<T> {
  const expectedEpoch = epoch, identity = client.scopeIdentity(); assertScope(device.deviceId, expectedEpoch); signal?.throwIfAborted();
  const nativeSelf = isElectronDesktopContext() && !getRemoteRuntime().enabled && account === identity &&
    catalog?.nativeSelf?.deviceId === device.deviceId && catalog.nativeSelf.employeeId === device.employeeId;
  const result = await client.executeTool({ toolName: 'p1_pipeline', args: { action, ...args, ...(projectActions.has(action) ? { project_id: projectScope.projectId } : {}) },
    // deviceId selects the remote transport. The exact native owner uses its
    // existing authenticated tool bridge, with the employee selector preserved.
    ...(nativeSelf ? {} : { deviceId: device.deviceId }), employeeId: device.employeeId, persistExecution: false, signal,
    x_aglit_ai_tool_reason: 'Operate employee pipeline' } as Parameters<typeof executeTool>[0]);
  signal?.throwIfAborted(); assertScope(device.deviceId, expectedEpoch);
  if (identity !== client.scopeIdentity()) throw Error('Employee access changed. Refresh to retry.');
  if (!result.success || result.isError || result.deferred) {
    // A computer that answered with a refusal (not the owner, no access) is reachable: keep its
    // own reason so the view never reports it as a connectivity failure.
    const refusal = result.raw !== undefined || result.httpStatus === 401 || result.httpStatus === 403 ||
      /\b(?:owner|permission|forbidden|not authori[sz]ed)\b/i.test(result.error ?? '');
    throw Object.assign(Error(result.error || 'Pipeline operation could not be confirmed. Inspect saved state.'),
      { refusal, httpStatus: result.httpStatus, code: result.code });
  }
  if (action === 'list' && (result.data as Json | undefined)?.projectId !== projectScope.projectId)
    throw Object.assign(Error('Update Aglit on this computer to view pipelines for the selected project.'), { refusal: true });
  return result.data as T;
}
const id = (device: Device, pipeline: Json) => 'device:' + device.deviceId + ':' + pipeline.id;

function pipelineDescription(device: Device, pipeline: Json) {
  return [pipeline.packagePath, 'Orchestrated by ' + (device.name || device.deviceId), pipeline.branch].filter(Boolean).join(' · ');
}

const state = (value: string) => value === 'failed' ? 'blocked' : value === 'interrupted' ? 'unknown' : value === 'pending' ? 'queued' : value;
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
    ? message(attempt.error) || (attempt.kind === 'agent' ? 'Workflow did not succeed. Inspect its original response and proof.' : 'Command admission failed. Inspect the recorded attempt before retrying.') : undefined;
  const refusal = typeof attempt.admissionRefusal === 'string' && attempt.admissionRefusal
    ? 'Runner reason: ' + attempt.admissionRefusal.slice(0, 300) : undefined;
  const observation = typeof attempt.observationError === 'string' && attempt.observationError
    ? 'Observation error: ' + (message(attempt.observationError) || 'Execution evidence is unavailable. The original work was not replayed.') : undefined;
  return [error, refusal, observation].filter(Boolean).join(' · ').slice(0, 2000) || undefined;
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
/** The device's own sentence for why a step, run or pipeline has not started. Structured barriers are not prose. */
function waitText(value: unknown): string | undefined {
  const text = typeof value === 'string' ? value.trim() : '';
  return text && !text.startsWith('{') ? text.slice(0, 300) : undefined;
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
  const commands = new Map<string, Json>((run?.commands || []).map((command: Json) => [command.key, command]));
  const steps = nodes.map((node: Json) => ({ id: node.key, name: node.name,
    ...(Array.isArray(node.needs) ? { needs: [...node.needs] } : {}),
    ...(commands.has(node.key) ? { commandState: commands.get(node.key)!.status,
      cancellationRequested: Boolean(commands.get(node.key)!.cancelRequestedAt),
      ...(commands.get(node.key)!.status === 'pending' && waitText(commands.get(node.key)!.waitReason)
        ? { waitReason: waitText(commands.get(node.key)!.waitReason) } : {}) } : {}),
    ...(node.employeeId ? { employeeId: node.employeeId } : {}), ...(node.platform ? { platform: node.platform } : {}),
    ...(node.manualApproval === true ? { manualApproval: true } : {}),
    ...(run && run.promotions?.[node.key]?.runId === run.id &&
      run.promotions[node.key].sourceCommit === run.sourceCommit &&
      run.promotions[node.key].configRevision === run.configRevision ? { promoted: true } : {}),
    ...(node.agent ? { agent: node.agent } : { script: node.command }) }));
  const stages = nodes.filter((node: Json) => !node.workflow).map((node: Json) => ({
    id: node.key, name: node.name, branch: node.branch,
    command: steps.find((step: Json) => step.id === node.key),
    workflows: nodes.filter((child: Json) => child.workflow && child.stageId === node.stageId && child.branch === node.branch)
      .map((child: Json) => steps.find((step: Json) => step.id === child.key)),
  }));
  const frozen = run ? { id: run.id, pipelineId: id(device, pipeline), sourceCommit: run.sourceCommit,
    status: run.cancelRequestedAt && run.status !== 'cancelled' ? 'paused'
      : run.historicalOnly && run.legacyHistoryComplete !== true ? 'unknown' : runnerUnavailable(run) ? 'blocked' : state(run.status),
    ...(run.historicalOnly ? {historicalOnly: true, legacyHistoryComplete: run.legacyHistoryComplete === true,
      ...(typeof run.nativeRecordedStatus === 'string' ? {nativeRecordedStatus: run.nativeRecordedStatus.slice(0,128)} : {})} : {}),
    ...(run.cancelRequestedAt ? {cancelRequestedAt: run.cancelRequestedAt} : {}),
    ...(run.status === 'waiting' && waitText(run.waitReason) ? {waitReason: waitText(run.waitReason)} : {}),
    createdAt: run.createdAt, startedAt: run.startedAt || null,
    completedAt: run.completedAt || null } : null;
  const savedAttempts = (run?.commands || []).flatMap((command: Json) =>
    command.attempts.map((attempt: Json, index: number) => {
      attempts.set(attempt.id, { device, pipeline, run: run!, command });
      const runner = isPipelineDeviceId(attempt.runner?.deviceId) ? attempt.runner.deviceId : undefined;
      const runnerName = catalog?.devices.find(entry => entry.deviceId === runner)?.name;
      return { id: attempt.id, runId: run!.id, stepId: command.key, attempt: index + 1,
        status: attempt.historicalOnly && attempt.closureConfirmed !== true ? 'unknown' : state(attempt.status),
        closureConfirmed: attempt.closureConfirmed === true,
        ...(attempt.historicalOnly ? {historicalOnly: true,
          ...(typeof attempt.nativeRecordedStatus === 'string' ? {nativeRecordedStatus: attempt.nativeRecordedStatus.slice(0,128)} : {})} : {}),
        exitCode: attempt.exitCode ?? null, signal: attempt.signal ?? null,
        startedAt: attempt.startedAt || null, completedAt: attempt.completedAt || null,
        logRef: attempt.id,
        ...(runner ? { runner: { deviceId: runner, ...(runnerName ? { name: runnerName.slice(0, 160) } : {}) } } : {}),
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
  const initialAccount = account;
  epoch++;
  owners.clear(); runs.clear(); attempts.clear(); views.clear(); deviceActivity.clear();
  const registration = root.querySelector<HTMLButtonElement>('#new-pipeline');
  if (registration) { registration.hidden = true; delete registration.dataset.canRegister; }
  renderConnectionStatus([]);
  options?.onProgress?.({ readAt: new Date().toISOString(), pipelines: [], runnerActivity: [] });
  let aggregateEpoch = epoch, accepting = true, catalogReady = false;
  const failures: string[] = [];
  let notice = '';
  const snapshot = () => ({ readAt: new Date().toISOString(), pipelines: [...(catalogReady ? views.values() : [])],
    runnerActivity: (catalogReady ? [...deviceActivity.values()].flat() : []).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 100)
      .map(({ ownerKey, ...row }) => ({ ...row, packagePath: row.packagePath ?? (ownerKey ? owners.get(ownerKey)?.pipeline.packagePath : undefined) })) });
  const check = () => {
    signal.throwIfAborted();
    if (!accepting || epoch !== aggregateEpoch) throw Error('Employee access changed. Refresh to read current pipelines.');
  };
  const publish = () => {
    check();
    renderConnectionStatus(notice ? [...failures, notice] : failures);
    options?.onProgress?.(snapshot());
  };
  const devices = async () => {
    let current: Catalog;
    try { current = await waitForRefresh(discover(), AbortSignal.any([signal, AbortSignal.timeout(20000)])); }
    catch (error) {
      check();
      if ([401, 403].includes((error as {status?: number})?.status ?? 0) || account !== client.scopeIdentity()) {
        catalogReady = false;
        for (const device of catalog?.devices ?? []) forgetDevice(device.deviceId, false);
        failures.push('Access to the pipeline computers changed. Reconnect to read their current status.');
      } else failures.push('Could not reach the pipeline computers to check the controller.');
      publish(); return;
    }
    signal.throwIfAborted();
    if (!accepting) return;
    if (initialAccount !== null && initialAccount !== account) throw Error('Employee access changed. Refresh to read current pipelines.');
    aggregateEpoch = epoch; catalogReady = true;
    publish();
    try {
      const responses = await Promise.allSettled(current.devices.map(async device => {
        const deviceSignal = AbortSignal.any([signal, AbortSignal.timeout(20000)]);
        const result = await waitForRefresh(pipeline<Json>(device, 'list', {}, deviceSignal), deviceSignal);
        check();
        if (result.deviceId !== device.deviceId || !Array.isArray(result.pipelines)) throw Error('Pipeline device identity mismatch.');
        return { device, result };
      }));
      check();
      const verified = responses.flatMap(response => response.status === 'fulfilled' ? [response.value] : []);
      const original = verified.find(({ device }) => device.deviceId === projectDevice(current)?.deviceId);
      if (registration && original?.result.canRegisterProject === true && !original.result.notice) {
        registration.dataset.canRegister = 'true'; registration.hidden = false;
      }
      const counts = new Map<string, number>();
      for (const { result } of verified) {
        if (result.notice) continue;
        for (const entry of result.pipelines) {
          if (!entry.admissionHold) counts.set(entry.id, (counts.get(entry.id) ?? 0) + 1);
        }
      }
      if ([...counts.values()].some(count => count > 1)) failures.push('Pipeline controller ownership is ambiguous. Refresh before operating.');
      // Report each refusal with the computer's own reason; only unanswered reads are unreachable.
      const refused = new Map<string, string[]>();
      let unreachable = false;
      responses.forEach((response, index) => {
        if (response.status !== 'rejected') return;
        const device = current.devices[index];
        const error = response.reason as (Error & { refusal?: boolean; httpStatus?: number; code?: string }) | undefined;
        const reason = error instanceof Error ? error.message : String(error);
        console.warn('[pipelines] Pipeline computer read failed', { deviceId: device.deviceId, employeeId: device.employeeId,
          projectId: projectScope.projectId, reason, status: error?.httpStatus, code: error?.code, refusal: error?.refusal === true });
        if (error?.refusal === true && reason) refused.set(reason, [...(refused.get(reason) ?? []), device.name || device.deviceId]);
        else unreachable = true;
      });
      for (const [reason, names] of refused) failures.push(names.join(', ') + ': ' + reason);
      if (unreachable) failures.push('Some Pipeline computers could not be reached.');
      for (const { device, result } of verified) projectCatalog(device, result, counts);
      // Refusals are answers: don't ask the user to wait for a controller to "connect".
      const onlyRefused = refused.size > 0 && !unreachable && failures.length === refused.size;
      if (!owners.size && ((failures.length && !onlyRefused) || verified.some(({ result }) => result.notice || result.pipelines.length)))
        notice = 'The active Pipeline controller could not be confirmed. Retry when it is connected.';
    } catch (error) {
      if (signal.aborted || !accepting || epoch !== aggregateEpoch) return;
      owners.clear(); runs.clear(); attempts.clear(); views.clear(); deviceActivity.clear();
      if (registration) { registration.hidden = true; delete registration.dataset.canRegister; }
      failures.push('Could not read the current pipelines from the controller.');
    }
    publish();
  };
  function projectCatalog(device: Device, result: Json, counts: Map<string, number>) {
      const activity: Activity[] = [];
      if (result.permissions?.manage === true && Array.isArray(result.runnerActivity)) {
        for (const row of result.runnerActivity.slice(0, 84)) {
          if (row?.deviceId !== device.deviceId || typeof row.id !== 'string' || typeof row.nodeKey !== 'string' ||
              typeof row.sourceCommit !== 'string' || typeof row.createdAt !== 'string' || !Number.isFinite(Date.parse(row.createdAt)) ||
              !['agent', 'command'].includes(row.kind) ||
              !['preparing', 'running', 'waiting', 'succeeded', 'failed', 'interrupted'].includes(row.status)) continue;
          const ownerKey = isPipelineDeviceId(row.sourceDeviceId) && typeof row.pipelineId === 'string'
            ? id({ ...device, deviceId: row.sourceDeviceId }, { id: row.pipelineId }) : undefined;
          activity.push({ id: row.id, runnerName: device.name, nodeKey: row.nodeKey, sourceCommit: row.sourceCommit, ownerKey,
            packagePath: typeof row.packagePath === 'string' ? row.packagePath : undefined,
            createdAt: row.createdAt, kind: row.kind, status: row.status, executionStarted: row.executionStarted === true,
            startedAt: typeof row.startedAt === 'string' ? row.startedAt : undefined,
            completedAt: typeof row.completedAt === 'string' ? row.completedAt : undefined,
            closureConfirmed: row.closureConfirmed === true });
        }
      }
      deviceActivity.set(device.deviceId, activity);
      for (const pipeline of result.pipelines) {
        if (result.notice || pipeline.admissionHold || counts.get(pipeline.id) !== 1) continue;
        const key = id(device, pipeline); owners.set(key, { device, pipeline });
        const latest = pipeline.currentRun;
        const projected = project(device, pipeline, latest, aggregateEpoch);
        views.set(key, { definition: { id: key, name: pipeline.name, description: pipelineDescription(device, pipeline),
          packageName: pipeline.packagePath, steps: projected.steps, stages: projected.stages, config: projected.config, layout: projected.configurationError ? [] : pipelineStages(latest?.config || pipeline.config),
          targetMetadata: latest?.targetMetadata || pipeline.targetMetadata || [] }, runnerId: device.deviceId, targetId: pipeline.id,
          reportKey: 'device-pipeline:' + device.deviceId, status: pipeline.currentRunUnavailable || projected.configurationError ? 'unknown' : projected.run?.status || 'queued',
          ...((pipeline.configurationError || projected.configurationError) ? {configurationError:String(pipeline.configurationError || projected.configurationError).slice(0,2000)} : {}),
          available: !pipeline.currentRunUnavailable && !pipeline.configurationError && !projected.configurationError, reportedAt: pipeline.currentRunUnavailable ? null : new Date().toISOString(), intervalSeconds: 15,
          run: projected.run, attempts: projected.attempts, attemptsTruncated: false,
          // With no open run this is the admission reason (for example low disk or a lane another run holds).
          ...(pipeline.status === 'waiting' && waitText(pipeline.waitReason) ? {waitReason: waitText(pipeline.waitReason)} : {}),
          controlMode: 'configuration', management: { canManage: !pipeline.admissionHold && result.permissions?.manage === true, canCancelRun: !pipeline.admissionHold && result.permissions?.cancelRun === true,
            canCancelStep: !pipeline.admissionHold && result.permissions?.cancelStep === true, sourceCommit: pipeline.sourceCommit,
            gates: pipeline.gates || {}, revision: pipeline.gateRevision || 0,
            ...(pipeline.activeRunId ? {activeRunId:pipeline.activeRunId} : {}), ...(Array.isArray(pipeline.openRunIds) ? {openRunIds:pipeline.openRunIds} : {}),
            ...(pipeline.stageCandidates ? {stageCandidates:pipeline.stageCandidates} : {}), ...(pipeline.stageDeployed ? {stageDeployed:pipeline.stageDeployed} : {}), ...(pipeline.lastRunId ? {lastRunId:pipeline.lastRunId} : {}),
            ...(pipeline.pendingSourceCommit ? {pendingSourceCommit:pipeline.pendingSourceCommit} : {}), ...(pipeline.lastRequestId ? {lastRequestId:pipeline.lastRequestId} : {}) },
          target: null, gates: [], recoveries: [], builds: [] });
      }
  }
  try {
    check();
    await waitForRefresh(devices(), signal);
  } finally {
    accepting = false; controller.abort();
  }
  if (epoch !== aggregateEpoch) throw Error('Employee access changed. Refresh to read current pipelines.');
  for (const [key, value] of runs) if (!owners.has(id(value.device, value.pipeline))) runs.delete(key);
  for (const [key, value] of attempts) if (!owners.has(id(value.device, value.pipeline))) attempts.delete(key);
  while (runs.size > 256) runs.delete(runs.keys().next().value!);
  while (attempts.size > 2048) attempts.delete(attempts.keys().next().value!);
  renderConnectionStatus(notice ? [...failures, notice] : failures);
  return snapshot();
}
function pageRoutes() {
  return [...owners.values()].map(({ device, pipeline }) => ({
    name: pipeline.name, description: pipelineDescription(device, pipeline),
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
    const log = await pipeline<Json>(owner.device, 'log', { pipelineId: owner.pipeline.id, runId: owner.run.id, commandId: owner.command.key, attemptId: parameters.attemptId });
    const proof = log.result ? readPipelineProof(log.result.message, log.result.truncated) : null;
    if (proof?.sourceCommit !== owner.run.sourceCommit || !proof?.cases.some(item => item.evidence.includes(reference)))
      throw Error('Evidence is absent from this run’s saved report.');
    assertScope(owner.device.deviceId, requestEpoch);
    const response = await client.requestScopedRemoteRaw({ deviceId: assetDeviceId },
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
  if (name === 'deviceCancelTask') {
    const owner = owners.get(parameters.pipelineId);
    const attemptId = (body as { attemptId?: string } | undefined)?.attemptId;
    if (!owner || typeof attemptId !== 'string') throw Error('Original Pipeline task reference required.');
    const access = await pipeline<Json>(owner.device, 'list');
    assertScope(owner.device.deviceId, requestEpoch);
    const current = access.pipelines?.find((item: Json) => item.id === owner.pipeline.id);
    if (access.permissions?.manage !== true || current?.admissionHold || !(Array.isArray(current?.openRunIds) ? current.openRunIds : [current?.activeRunId]).includes(parameters.runId))
      throw Error('Pipeline ownership or active run changed. Refresh before cancelling.');
    const run = await pipeline<Json>(owner.device, 'get_run', { pipelineId: owner.pipeline.id, runId: parameters.runId });
    assertScope(owner.device.deviceId, requestEpoch);
    const attempt = run.commands?.find((command: Json) => command.key === parameters.commandId)?.attempts?.at(-1);
    const task = attempt?.task;
    const device = catalog?.devices.find(device => device.deviceId === task?.deviceId && device.employeeId === task?.employeeId);
    if (run.historicalOnly || attempt?.id !== attemptId || attempt.closureConfirmed === true ||
        typeof task?.taskId !== 'string' || !device)
      throw Error('Original active Pipeline task is unavailable. Refresh before cancelling.');
    const result = await client.executeTool({
      toolName: 'p1_task',
      args: { action: 'cancel', taskId: task.taskId },
      deviceId: device.deviceId,
      employeeId: device.employeeId,
      x_aglit_ai_tool_reason: 'Cancel the selected Pipeline task from Console',
    });
    assertScope(device.deviceId, requestEpoch);
    if (!result.success || result.isError || result.deferred || result.data?.cancelled !== true)
      throw Error(result.error || 'Task cancellation has not been confirmed. Check the original task before retrying.');
    return { handled: true, value: result.data };
  }
  if (name === 'devicePromote') {
    const owner = owners.get(parameters.pipelineId);
    if (!owner || owner.pipeline.admissionHold || !body || typeof body !== 'object' || Array.isArray(body)) throw Error('Pipeline candidate is unavailable.');
    const value = await pipeline<Json>(owner.device, 'promote', { ...body, pipeline_id: owner.pipeline.id });
    assertScope(owner.device.deviceId, requestEpoch);
    return { handled: true, value };
  }
  if (name === 'deviceDeploy') {
    const owner = owners.get(parameters.pipelineId);
    if (!owner || owner.pipeline.admissionHold || !body || typeof body !== 'object' || Array.isArray(body)) throw Error('Pipeline candidate is unavailable.');
    const value = await pipeline<Json>(owner.device, 'deploy', { ...body, pipelineId: owner.pipeline.id });
    assertScope(owner.device.deviceId, requestEpoch);
    return { handled: true, value };
  }
  if (['deviceRun', 'deviceGate', 'deviceRetry', 'deviceCancelRun', 'deviceCancelStep'].includes(name)) {
    const owner = owners.get(parameters.pipelineId);
    if (!owner || owner.pipeline.admissionHold) throw Error('Use the active Pipeline controller to change this pipeline.');
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error('Invalid pipeline operation.');
    const action = name === 'deviceRun' ? 'request_run' : name === 'deviceGate' ? 'set_gate'
      : name === 'deviceCancelRun' ? 'cancel_run' : name === 'deviceCancelStep' ? 'cancel_command' : 'retry_command';
    const value = await pipeline<Json>(owner.device, action, { ...body, pipelineId: owner.pipeline.id,
      ...(name === 'deviceGate' || name === 'deviceRetry' || name === 'deviceCancelStep' ? { commandId: parameters.commandId } : {}),
      ...(name === 'deviceRetry' || name === 'deviceCancelRun' || name === 'deviceCancelStep' ? { runId: parameters.runId } : {}) });
    assertScope(owner.device.deviceId, requestEpoch);
    return { handled: true, value };
  }

  if (name === 'runs') {
    const owner = owners.get(selection.get('pipelineId') || '');
    if (!owner) return { handled: false };
    const history = await pipeline<Json>(owner.device, 'list_runs', { pipelineId: owner.pipeline.id, ...(selection.get('cursor') ? { before: selection.get('cursor')! } : {}) });
    assertScope(owner.device.deviceId, requestEpoch);
    return { handled: true, value: { pipelineId: id(owner.device, owner.pipeline),
      runs: history.runs.map((run: Json) => project(owner.device, owner.pipeline, run, requestEpoch).run), nextCursor: history.hasMore ? history.nextCursor || null : null } };
  }
  if (name === 'run' && !runs.has(parameters.runId) && parameters.pipelineId) {
    const owner = owners.get(parameters.pipelineId);
    if (!owner) throw Error('Original Pipeline owner is unavailable.');
    const run = await pipeline<Json>(owner.device, 'get_run', { pipelineId: owner.pipeline.id, runId: parameters.runId });
    assertScope(owner.device.deviceId, requestEpoch);
    if (run.id !== parameters.runId || run.pipelineId !== owner.pipeline.id)
      throw Error('Original Pipeline run could not be confirmed.');
    return { handled: true, value: project(owner.device, owner.pipeline, run, requestEpoch) };
  }
  const saved = runs.get(parameters.runId);
  if ((name === 'run' || name === 'logs') && saved) {
    if (name === 'run') {
      const run = await pipeline<Json>(saved.device, 'get_run', { pipelineId: saved.pipeline.id, runId: parameters.runId });
      assertScope(saved.device.deviceId, requestEpoch);
      return { handled: true, value: project(saved.device, saved.pipeline, run, requestEpoch) };
    }
    const attempt = attempts.get(parameters.attemptId);
    if (!attempt || attempt.run.id !== parameters.runId) throw Error('Attempt owner could not be confirmed.');
    const log = await pipeline<Json>(saved.device, 'log', { pipelineId: saved.pipeline.id, runId: parameters.runId, commandId: attempt.command.key, attemptId: parameters.attemptId });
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
  button.hidden = true;
  const dialog = document.createElement('dialog'); dialog.className = 'pipeline-registration';
  const form = document.createElement('form');
  const heading = document.createElement('h2'); heading.textContent = 'New Pipeline';
  const employee = document.createElement('select'); employee.required = true;
  const repository = document.createElement('input'); repository.required = true; repository.placeholder = 'https://github.com/organization/repository'; repository.autocomplete = 'off';
  const branch = document.createElement('input'); branch.placeholder = 'Repository default branch'; branch.autocomplete = 'off';
  const hint = document.createElement('p'); hint.textContent = 'The orchestrator uses its existing Git access to initialize every .aglit/pipelines.yaml in this repository. Steps run on their assigned devices after their dependencies finish.';
  const inspect = document.createElement('button'); inspect.type = 'button'; inspect.textContent = 'Discover Pipeline files';
  const file = document.createElement('ul');
  const selected = document.createElement('p'); selected.setAttribute('role', 'status');
  let discovery: {deviceId: string; employeeId?: string; identity: string; epoch: number; repositoryUrl: string; branch: string; sourceCommit: string; input: string; paths: string[]} | null = null;
  const inputKey = () => JSON.stringify([employee.value, repository.value.trim(), branch.value.trim()]);
  const invalidate = () => { discovery = null; file.replaceChildren(); selected.textContent = ''; paintSelection(); };
  const paintSelection = () => {
    const valid = discovery && discovery.epoch === epoch && discovery.input === inputKey() && discovery.paths.length > 0;
    submit.disabled = busy || !permission || (!valid && !repository.value.trim());
    selected.textContent = valid ? discovery!.paths.length + ' pipelines · Source ' + discovery!.sourceCommit.slice(0, 12) : '';
  };
  const status = document.createElement('p'); status.setAttribute('role', 'status');
  const submit = document.createElement('button'); submit.type = 'submit'; submit.textContent = 'Initialize repository pipelines';
  const cancel = document.createElement('button'); cancel.type = 'button'; cancel.textContent = 'Cancel'; cancel.onclick = () => dialog.close();
  const field = (text: string, control: HTMLElement) => { const label = document.createElement('label'); label.append(text, control); return label; };
  form.append(heading, field('Orchestrator device', employee), field('Git repository', repository), field('Branch (optional)', branch), hint, file, selected, status, cancel, submit);
  dialog.append(form); (root instanceof Document ? root.body : root).append(dialog);
  let busy = false, selectionRevision = 0, dialogRevision = 0;
  let permission: { deviceId: string; epoch: number; revision: number } | null = null;
  const check = async (preserveStatus = false) => {
    const revision = ++selectionRevision, checkedEpoch = epoch, deviceId = employee.value;
    permission = null; inspect.disabled = true; submit.disabled = true;
    if (!preserveStatus) status.textContent = 'Checking device access…';
    const device = catalog?.devices.find(value => value.deviceId === deviceId);
    if (!device || !dialog.open || busy) return;
    try {
      const result = await pipeline<Json>(device, 'list');
      assertScope(device.deviceId, checkedEpoch);
      if (revision !== selectionRevision || employee.value !== device.deviceId || !dialog.open || busy) return;
      if (result.canRegisterProject !== true || result.notice) {
        status.textContent = 'Initialize pipelines on the original project computer.';
        return;
      }
      permission = { deviceId, epoch: checkedEpoch, revision };
      inspect.disabled = false; paintSelection();
      if (!preserveStatus) status.textContent = '';
    } catch (error) {
      if (revision === selectionRevision && employee.value === deviceId && dialog.open && !busy)
        status.textContent = error instanceof Error ? error.message : 'Device unavailable.';
    }
  };
  employee.onchange = () => { invalidate(); if (!busy) void check(); };
  repository.oninput = branch.oninput = invalidate;
  dialog.addEventListener('close', () => { dialogRevision++; selectionRevision++; permission = null; inspect.disabled = true; invalidate(); });
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  window.addEventListener('aglit:pipeline-access-revoked', () => {
    selectionRevision++; permission = null; inspect.disabled = true; invalidate();
    if (dialog.open && !busy) status.textContent = 'Employee access changed. Select an available device to retry.';
  }, { signal: listeners.signal });
  const open = async () => {
    if (busy) return;
    dialog.showModal(); invalidate(); inspect.disabled = true; permission = null;
    const revision = ++dialogRevision; selectionRevision++;
    status.textContent = 'Loading the project computer…'; employee.replaceChildren();
    try {
      const result = await discover();
      if (!dialog.open || revision !== dialogRevision) return;
      const device = projectDevice(result);
      if (!device) { status.textContent = 'The project computer is unavailable.'; return; }
      const option = document.createElement('option');
      option.value = device.deviceId; option.textContent = device.name;
      employee.append(option);
      await check();
    } catch (error) { if (dialog.open && revision === dialogRevision) status.textContent = error instanceof Error ? error.message : 'Unable to load devices.'; }
  };
  button.onclick = () => void open();
  const inspectRepository = async () => {
    if (busy || inspect.disabled || !permission || permission.epoch !== epoch || !repository.reportValidity()) return;
    const device = catalog?.devices.find(value => value.deviceId === employee.value);
    if (!device) return;
    const key = inputKey(), operationEpoch = epoch;
    invalidate(); busy = true; inspect.disabled = cancel.disabled = employee.disabled = repository.disabled = branch.disabled = true;
    status.textContent = 'Discovering package Pipeline files…';
    try {
      const result = await pipeline<Json>(device, 'inspect_repository', {repositoryUrl: repository.value.trim(),
        ...(branch.value.trim() ? {branch: branch.value.trim()} : {})});
      assertScope(device.deviceId, operationEpoch);
      if (!dialog.open || inputKey() !== key || !Array.isArray(result.files) || !/^[a-f0-9]{40}$/.test(result.sourceCommit))
        throw Error('Discovery could not be confirmed. Select the repository again.');
      discovery = {deviceId: device.deviceId, employeeId: device.employeeId, identity: client.scopeIdentity(), epoch: operationEpoch, input: key, repositoryUrl: result.repositoryUrl,
        branch: result.branch, sourceCommit: result.sourceCommit, paths: result.files.map((value: Json) => value.configPath)};
      for (const value of result.files) { const item = document.createElement('li');
        item.textContent = value.packageName + ' · ' + value.configPath; file.append(item); }
      status.textContent = result.files.length ? 'All discovered pipelines will be initialized.' : 'No valid package Pipeline files found.';
      if (result.configurationErrors?.length) status.textContent += ' ' + result.configurationErrors.map((value: Json) => value.configPath + ': ' + value.message).join(' · ');
    } catch (error) { status.textContent = error instanceof Error ? error.message : 'Discovery unavailable.'; }
    finally {
      busy = false; cancel.disabled = employee.disabled = repository.disabled = branch.disabled = false;
      inspect.disabled = !permission || permission.epoch !== epoch; paintSelection();
    }
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (busy || submit.disabled || !permission || permission.deviceId !== employee.value ||
        permission.revision !== selectionRevision) return;
    if (!discovery) await inspectRepository();
    if (busy || !permission || permission.epoch !== epoch) return;
    const snapshot = discovery;
    if (!snapshot || snapshot.identity !== client.scopeIdentity() || snapshot.input !== inputKey() || !snapshot.paths.length) return;
    const selectedDeviceId = employee.value;
    const body = {repositoryUrl: snapshot.repositoryUrl, branch: snapshot.branch, sourceCommit: snapshot.sourceCommit};
    busy = true; permission = null; selectionRevision++;
    submit.disabled = true; inspect.disabled = true; cancel.disabled = true; employee.disabled = true; repository.disabled = true; branch.disabled = true;
    status.textContent = 'Checking current device access…';
    try {
      // A dialog may stay open indefinitely. Re-read both catalog authorization and
      // canonical management permission immediately before the explicit mutation.
      const current = await discover();
      const device = current.devices.find(value => value.deviceId === selectedDeviceId);
      if (!device) throw Error('The selected employee device is no longer available to your account.');
      const operationEpoch = epoch, result = await pipeline<Json>(device, 'list');
      assertScope(device.deviceId, operationEpoch);
      if (result.canRegisterProject !== true || result.notice) throw Error('Pipeline setup is unavailable on this computer.');
      if (employee.value !== selectedDeviceId || !dialog.open) throw Error('The selected device changed. Select it again before creating a pipeline.');
      if (snapshot.identity !== client.scopeIdentity() || snapshot.deviceId !== device.deviceId || snapshot.employeeId !== device.employeeId)
        throw Error('Employee access changed. Discover Pipeline files again.');
      status.textContent = 'Initializing repository pipelines…';
      const saved = await pipeline<Json>(device, 'register_repository', body);
      assertScope(device.deviceId, operationEpoch);
      const readback = await pipeline<Json>(device, 'list');
      assertScope(device.deviceId, operationEpoch);
      if (!readback.repositories?.some((value: Json) => value.id === saved.id && snapshot.paths.every(path => value.pipelineIds?.some((id: string) =>
        readback.pipelines?.some((value: Json) => value.id === id && value.configPath === path)))))
        throw Error('Registration readback could not be confirmed. Inspect saved state before retrying.');
      dialog.close();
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
const remote = { api, pageRoutes,
  chatUrl: (employeeId: string, sessionId: string, deviceId: string) =>
    new URL(buildEmployeeChatPath(employeeId, { sessionId, deviceId }), resolvePublicAccountOrigin(window.location.origin)).href,
  employeeName: (employeeId: string) => catalog?.devices.find(device => device.employeeId === employeeId)?.name,
  deviceName: (deviceId: string) => catalog?.devices.find(device => device.deviceId === deviceId)?.name,
};
host.aglitPipelineRemote = remote;
setupRegistration();
return { remote, dispose: () => {
  listeners.abort();
  epoch++; account = null; catalog = null;
  views.clear(); owners.clear(); runs.clear(); attempts.clear(); deviceActivity.clear();
  for (const dialog of root.querySelectorAll('dialog')) (dialog as HTMLDialogElement).close();
  if (host.aglitPipelineRemote === remote) delete host.aglitPipelineRemote;
} };
}
