import { createScopedRemoteTransport } from '../../desktop-app/src/api/scoped-remote-transport';
import { compilePipelineConfig } from './pipeline-config.cjs';

type Device = { deviceId: string; name: string; platform?: string; lastSeen?: string; apiPath: string };
type Catalog = { authenticatedEmail: string; transport: 'device-encrypted'; devices: Device[] };
type Json = Record<string, any>;
const host = window as unknown as {
  pipelineRoutes: Record<string, string>;
  aglitPipelineBrowserStart?: () => void;
  aglitPipelineRemote?: { api: typeof api; pageRoutes: typeof pageRoutes };
};
let account: string | null = null, epoch = 0, catalog: Catalog | null = null;
const views = new Map<string, Json>();
const owners = new Map<string, { device: Device; pipeline: Json }>();
const runs = new Map<string, { device: Device; pipeline: Json; run: Json }>();
const attempts = new Map<string, { device: Device; pipeline: Json; run: Json; command: Json }>();
const csrf = () => document.cookie.split(';').map(value => value.trim()).find(value => value.startsWith('aglit_csrf_token='))?.split('=').slice(1).join('=');
const transport = createScopedRemoteTransport({
  getRemoteUserEmail: () => account,
  getRemotePublicApiAuthHeaders: () => ({ ...(csrf() ? { 'X-Aglit-CSRF': decodeURIComponent(csrf()!) } : {}) }),
  getScopeEpoch: () => epoch,
  // Standalone pipelines do not hydrate chats or maintain a chat warm-read cache.
  rememberWarmChatRead: () => undefined, warmChatReadInvalidation: () => 0,
  clearWarmChatReads: () => undefined, revokeWarmChatRead: () => undefined,
});
async function discover(): Promise<Catalog> {
  const response = await fetch('/remote-access/api/pipelines', {
    credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(15000),
    headers: { 'X-Aglit-Remote-Session': '' },
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.message || result.error || 'Unable to read accessible employee devices.');
  if (result.transport !== 'device-encrypted' || typeof result.authenticatedEmail !== 'string' || !Array.isArray(result.devices))
    throw Error('Employee pipeline catalog could not be confirmed.');
  const next = result.authenticatedEmail.trim().toLowerCase();
  if (next !== account) { epoch++; owners.clear(); runs.clear(); attempts.clear(); views.clear(); account = next; }
  return catalog = result;
}
function path(device: Device, suffix = '') {
  return '/remote-access/api/pipelines' + suffix + '?deviceId=' + encodeURIComponent(device.deviceId);
}
const read = <T,>(device: Device, suffix = '', query = '') =>
  transport.requestScopedRemoteJson<T>({ deviceId: device.deviceId }, path(device, suffix) + query, 'GET', undefined, { timeoutMs: 30000 });
const write = <T,>(device: Device, suffix: string, body: unknown) =>
  transport.requestScopedRemoteJson<T>({ deviceId: device.deviceId }, path(device, suffix), 'POST', body, { timeoutMs: 120000 });
const id = (device: Device, pipeline: Json) => 'device:' + device.deviceId + ':' + pipeline.id;
const state = (value: string) => value === 'failed' ? 'blocked' : value === 'interrupted' ? 'unknown' : value === 'pending' ? 'queued' : value === 'skipped' ? 'cancelled' : value;
function project(device: Device, pipeline: Json, run?: Json) {
  const config = run?.config || pipeline.config;
  const nodes = run?.nodes || compilePipelineConfig(config).nodes;
  const steps = nodes.map((node: Json) => ({ id: node.key, name: node.name,
    ...(node.agent ? { agent: node.agent } : { script: node.command }) }));
  const stages = nodes.filter((node: Json) => !node.workflow).map((node: Json) => ({
    id: node.key, name: node.name, branch: node.branch, needs: node.needs,
    command: steps.find((step: Json) => step.id === node.key),
    workflows: nodes.filter((child: Json) => child.workflow && child.stageId === node.stageId && child.branch === node.branch)
      .map((child: Json) => steps.find((step: Json) => step.id === child.key)),
  }));
  const frozen = run ? { id: run.id, pipelineId: id(device, pipeline), sourceCommit: run.sourceCommit,
    status: state(run.status), createdAt: run.createdAt, startedAt: run.startedAt || null,
    completedAt: run.completedAt || null } : null;
  const savedAttempts = (run?.commands || []).flatMap((command: Json) =>
    command.attempts.map((attempt: Json, index: number) => {
      attempts.set(attempt.id, { device, pipeline, run: run!, command });
      return { id: attempt.id, runId: run!.id, stepId: command.key, attempt: index + 1,
        status: state(attempt.status), exitCode: attempt.exitCode ?? null, signal: null,
        startedAt: attempt.startedAt || null, completedAt: attempt.completedAt || null,
        logRef: attempt.id, ...(attempt.task ? { task: attempt.task } : {}) };
    }));
  if (run) runs.set(run.id, { device, pipeline, run });
  return { run: frozen, steps, stages, attempts: savedAttempts, attemptsTruncated: false,
    config: { file: pipeline.configPath, sourceCommit: run?.sourceCommit || pipeline.sourceCommit,
      sha256: run?.configRevision || pipeline.configRevision, branch: '' } };
}
async function legacy(name: string, query = ''): Promise<Json | null> {
  const route = host.pipelineRoutes[name];
  if (!route) return null;
  const response = await fetch(route + query, { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(15000) });
  // Legacy Aglit releases retain their separate operator policy.
  if (response.status === 403) return null;
  if (!response.ok) throw Error('Existing pipeline history is temporarily unavailable.');
  return response.json();
}
async function aggregate() {
  const current = await discover();
  const authorized = new Set(current.devices.map(device => device.deviceId));
  for (const [key, value] of owners) if (!authorized.has(value.device.deviceId)) { owners.delete(key); views.delete(key); }
  const failures: string[] = [];
  const queue = [...current.devices];
  await Promise.all(Array.from({ length: Math.min(3, queue.length) }, async () => {
    while (queue.length) {
      const device = queue.shift()!;
      try {
        const result = await read<Json>(device);
        if (result.deviceId !== device.deviceId || !Array.isArray(result.pipelines)) throw Error('Pipeline device identity mismatch.');
        const present = new Set<string>();
        for (const pipeline of result.pipelines) {
          const key = id(device, pipeline); present.add(key); owners.set(key, { device, pipeline });
          const history = await read<Json>(device, '/' + encodeURIComponent(pipeline.id) + '/runs');
          const latest = history.runs?.[0];
          const projected = project(device, pipeline, latest);
          views.set(key, { definition: { id: key, name: pipeline.name, description: device.name + ' · ' + pipeline.packagePath,
            packageName: pipeline.packagePath, steps: projected.steps, stages: projected.stages, layout: pipeline.config.stages,
            targetMetadata: [] }, runnerId: device.deviceId, targetId: pipeline.id,
            reportKey: 'device-pipeline:' + device.deviceId, status: projected.run?.status || 'queued',
            available: true, reportedAt: new Date().toISOString(), intervalSeconds: 15,
            run: projected.run, attempts: projected.attempts, attemptsTruncated: false,
            controlMode: 'configuration', target: null, gates: [], recoveries: [], builds: [] });
        }
        for (const [key, owner] of owners) if (owner.device.deviceId === device.deviceId && !present.has(key)) { owners.delete(key); views.delete(key); }
      } catch (error) {
        failures.push(device.name + ': ' + (error instanceof Error ? error.message : 'Unavailable'));
        for (const [key, owner] of owners) if (owner.device.deviceId === device.deviceId) {
          const previous = views.get(key); if (previous) views.set(key, { ...previous, available: false });
        }
      }
    }
  }));
  const status = document.getElementById('pipeline-device-status');
  if (status) status.textContent = failures.join(' · ');
  let prior: Json | null = null;
  try { prior = await legacy('pipelines'); } catch (error) {
    if (status) status.textContent += (status.textContent ? ' · ' : '') + (error instanceof Error ? error.message : 'Existing release status unavailable');
  }
  return { readAt: new Date().toISOString(), pipelines: [...(prior?.pipelines || []), ...views.values()] };
}
function pageRoutes() {
  return [...owners.values()].map(({ device, pipeline }) => ({
    name: pipeline.name + ' · ' + device.name, description: pipeline.packagePath,
    path: '/p/' + encodeURIComponent(device.deviceId) + '/' + encodeURIComponent(pipeline.id),
    aliases: [], pipelineId: id(device, pipeline),
  }));
}
async function api(name: string, _body?: unknown, query = '', parameters: Record<string, string> = {}) {
  if (name === 'pipelines') return { handled: true, value: await aggregate() };
  const selection = new URLSearchParams(query);
  if (name === 'runs') {
    const owner = owners.get(selection.get('pipelineId') || '');
    if (!owner) return { handled: false };
    const history = await read<Json>(owner.device, '/' + encodeURIComponent(owner.pipeline.id) + '/runs',
      selection.get('cursor') ? '&before=' + encodeURIComponent(selection.get('cursor')!) : '');
    return { handled: true, value: { pipelineId: id(owner.device, owner.pipeline),
      runs: history.runs.map((run: Json) => project(owner.device, owner.pipeline, run).run), nextCursor: history.nextCursor || null } };
  }
  const saved = runs.get(parameters.runId);
  if ((name === 'run' || name === 'logs') && saved) {
    if (name === 'run') {
      const run = await read<Json>(saved.device, '/' + encodeURIComponent(saved.pipeline.id) + '/runs/' + encodeURIComponent(parameters.runId));
      return { handled: true, value: project(saved.device, saved.pipeline, run) };
    }
    const attempt = attempts.get(parameters.attemptId);
    if (!attempt || attempt.run.id !== parameters.runId) throw Error('Attempt owner could not be confirmed.');
    const log = await transport.requestScopedRemoteJson<Json>({ deviceId: saved.device.deviceId },
      path(saved.device, '/' + encodeURIComponent(saved.pipeline.id) + '/runs/' + encodeURIComponent(parameters.runId) +
        '/commands/' + encodeURIComponent(attempt.command.key) + '/logs') + '&attemptId=' + encodeURIComponent(parameters.attemptId),
      'GET', undefined, { timeoutMs: 30000 });
    const after = Number(selection.get('after') || 0);
    const chunks = (log.chunks || []).filter((chunk: Json) => chunk.sequence > after).slice(0, 256);
    const complete = Boolean(log.complete);
    return { handled: true, value: { available: true, after,
      nextCursor: complete ? null : (chunks.at(-1)?.sequence || after),
      complete, truncated: Boolean(log.truncated), chunks } };
  }
  return { handled: false };
}
function setupRegistration() {
  const button = document.getElementById('new-pipeline') as HTMLButtonElement | null;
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
  dialog.append(form); document.body.append(dialog);
  const check = async () => {
    submit.disabled = true; status.textContent = 'Checking device access…';
    const device = catalog?.devices.find(value => value.deviceId === employee.value); if (!device) return;
    try { const result = await read<Json>(device); if (employee.value !== device.deviceId) return;
      submit.disabled = result.permissions?.manage !== true;
      status.textContent = submit.disabled ? 'You can view pipelines on this device. Its owner must register repositories.' : '';
    } catch (error) { if (employee.value === device.deviceId) status.textContent = error instanceof Error ? error.message : 'Device unavailable.'; }
  };
  employee.onchange = () => { void check(); };
  button.onclick = async () => {
    dialog.showModal(); submit.disabled = true; status.textContent = 'Loading employee devices…'; employee.replaceChildren();
    try {
      const result = await discover();
      for (const device of result.devices) { const option = document.createElement('option'); option.value = device.deviceId; option.textContent = device.name + (device.platform ? ' · ' + device.platform : ''); employee.append(option); }
      if (!result.devices.length) { status.textContent = 'No employee devices are available to your account.'; return; }
      await check();
    } catch (error) { status.textContent = error instanceof Error ? error.message : 'Unable to load devices.'; }
  };
  form.onsubmit = async event => {
    event.preventDefault(); if (submit.disabled) return;
    const device = catalog?.devices.find(value => value.deviceId === employee.value); if (!device) return;
    submit.disabled = true; cancel.disabled = true; status.textContent = 'Registering repository and discovering pipelines…';
    try {
      const result = await write<Json>(device, '/repositories', {
        repositoryUrl: repository.value.trim(), ...(branch.value.trim() ? { branch: branch.value.trim() } : {}),
      });
      const errors = result.configurationErrors || [];
      if (errors.length) { status.textContent = errors.map((error: Json) => error.message || error.error || String(error)).join(' · '); }
      else if (!result.pipelineIds?.length) status.textContent = 'Repository registered. Add a package .aglit/pipelines.yaml file and push it to the tracked branch.';
      else dialog.close();
      window.dispatchEvent(new Event('aglit:pipelines-changed'));
    } catch (error) { status.textContent = error instanceof Error ? error.message : 'Registration failed. Check the saved repository before retrying.'; }
    finally { cancel.disabled = false; submit.disabled = false; }
  };
}
host.aglitPipelineRemote = { api, pageRoutes };
setupRegistration();
host.aglitPipelineBrowserStart?.();
