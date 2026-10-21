import type { components } from '@aglit-ai/types/generated/public-api-types';
import type { managementComponents } from '@aglit-ai/shared-ui/management';
import type { PipelinePageRoute } from './contracts';

/** Pipelines display native runs and command attempts; controls retain their existing CAS boundary. */
export function pipelineBrowser(pageRoutes: PipelinePageRoute[], management: typeof managementComponents) {
  type View = components['schemas']['PipelineView'];
  type ReadModel = components['schemas']['PipelineReadModel'];
  type Run = components['schemas']['PipelineRun'];
  type Attempt = components['schemas']['PipelineStepAttempt'];
  type RunList = components['schemas']['PipelineRunList'];
  type RunDetail = components['schemas']['PipelineRunDetail'];
  type LogRead = components['schemas']['PipelineLogRead'];
  type ArchivedHistory = components['schemas']['PipelineArchivedHistory'];
  type Queue = View & { key: View['reportKey'] };
  type Target = components['schemas']['PipelinePackageCdTarget'] & { owner: Queue };
  type Gate = components['schemas']['PipelinePackageCdGateState'];
  type BuildEntry = components['schemas']['PipelinePackageCdBuildEntry'];
  type BuildSelection = Omit<components['schemas']['PipelinePackageCdBuildRequest'], 'requestedAt'>;
  type BuildSubmission = { request: BuildSelection; state: 'pending' | 'uncertain' };
  type RecoveryEntry = components['schemas']['PipelinePackageCdRecoveryEntry'];
  type RetrySelection = Omit<components['schemas']['PipelinePackageCdRecoveryRequest'], 'requestedAt'>;
  type RetrySubmission = { request: RetrySelection; state: 'pending' | 'uncertain' };
  type NativeJob = components['schemas']['PipelineJob'];
  type NativeSource = components['schemas']['PipelineSource'];
  type WindowsBuildCommand = { action: 'build'; requestId: string; buildMode: 'native'; deploymentTarget: 'guest-desktop'; platform: 'win'; deviceId: 'ecc0ab8810cb1ebf'; sha: string };
  type WindowsBuildIntent = { command: WindowsBuildCommand; state: 'pending' | 'uncertain' | 'rejected'; reason?: string };
  const { element, append, actionButton } = management();
  const routes = (window as unknown as { pipelineRoutes: Record<string, string> }).pipelineRoutes;
  const list = document.querySelector<HTMLElement>('#pipeline-list')!;
  const detail = document.querySelector<HTMLElement>('#pipeline-detail')!;
  const title = document.querySelector<HTMLElement>('#pipeline-title')!;
  const back = document.querySelector<HTMLAnchorElement>('#pipeline-back')!;
  const separator = document.querySelector<HTMLElement>('#pipeline-breadcrumb-separator')!;
  const description = document.querySelector<HTMLElement>('#pipeline-description')!;
  const badge = document.querySelector<HTMLElement>('#cd-badge')!;
  const message = document.querySelector<HTMLElement>('#message')!;
  const sync = document.querySelector<HTMLElement>('#sync-state')!;
  const refreshButton = document.querySelector<HTMLButtonElement>('#refresh')!;
  const cleanPaths = location.hostname === 'pipelines.aglit.ai';
  let pipelines: Queue[] = [], readAvailable = false, active = true, pending = false, needsSignIn = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const reads = new Set<AbortController>();
  const requested = new Map<string, { gate: Gate; requestedAt: number }>();
  const buildSubmissions = new Map<string, BuildSubmission>();
  const retrySubmissions = new Map<string, RetrySubmission>();
  const windowsBuildKey = 'aglit-pipeline-public-windows-desktop-build-v1';
  let windowsBuildIntent: WindowsBuildIntent | undefined;
  let windowsBuildStorageAvailable = true, windowsBuildAvailable = false;
  let windowsBuildSource: NativeSource | undefined, windowsBuildJobs: NativeJob[] = [], windowsBuildCheckedAt = 0, windowsBuildError = '';
  const visible = () => active && document.visibilityState === 'visible';
  const page = () => pageRoutes.find(route => cleanPaths ? route.path === location.pathname : route.name === location.hash.slice(1));
  const short = (sha?: string) => sha?.slice(0, 12) || 'Not reported';
  const date = (value: string) => new Date(value).toLocaleString();
  const pipelineLabel = (queue: Queue) => queue.definition.name;
  const reportCurrent = (queue?: Queue) => {
    const age = queue?.reportedAt ? Date.now() - Date.parse(queue.reportedAt) : Infinity;
    return readAvailable && age >= 0 && age <= Math.max(120000, (queue?.intervalSeconds ?? 60) * 3000);
  };
  const fresh = (queue?: Queue) => Boolean(queue?.available) && reportCurrent(queue);
  const gateId = (owner: string, gate: Pick<Gate, 'targetId' | 'stage'>) => owner + ':' + gate.targetId + ':' + gate.stage;
  function observedGate(owner: string, gate: Gate): Gate {
    const key = gateId(owner, gate), saved = requested.get(key);
    if (!saved?.gate.value) return gate;
    const age = Date.now() - saved.requestedAt;
    if (age < 0 || age >= 120000 || gate.value && gate.value.revision >= saved.gate.value.revision) { requested.delete(key); return gate; }
    return gate.available && gate.value ? saved.gate : gate;
  }
  function canonicalize() {
    if (!cleanPaths) return;
    let hash = ''; try { hash = decodeURIComponent(location.hash.slice(1)); } catch {}
    const path = location.pathname.replace(/\/$/, '');
    const selected = path === '' || path === '/pipeline'
      ? pageRoutes.find(route => route.name === hash || route.aliases.includes('/' + hash))
      : pageRoutes.find(route => route.path === path || route.aliases.includes(path));
    const next = selected?.path || '/';
    if (location.pathname !== next || location.hash) history.replaceState(null, '', next + location.search);
  }
  function stopReads() { clearTimeout(timer); for (const read of reads) read.abort(); reads.clear(); }
  async function api(name: string, body?: unknown, query = '', parameters: Record<string, string> = {}): Promise<unknown> {
    const controller = new AbortController(); if (!body) reads.add(controller);
    const timeout = setTimeout(() => controller.abort('request-timeout'), 15000);
    const csrf = document.cookie.split(';').map(value => value.trim()).find(value => value.startsWith('aglit_csrf_token='));
    let route = routes[name];
    for (const [key, value] of Object.entries(parameters)) route = route.replace(':' + key, encodeURIComponent(value));
    try {
      const response = await fetch(route + query, { method: body ? 'POST' : 'GET', credentials: 'same-origin', signal: controller.signal,
        headers: body ? { 'Content-Type': 'application/json', 'X-AGLIT-CSRF': csrf ? decodeURIComponent(csrf.slice(csrf.indexOf('=') + 1)) : '' } : {}, body: body ? JSON.stringify(body) : undefined });
      if (response.status === 401 || response.status === 403) { needsSignIn = true; throw Error('Reload this page to sign in again.'); }
      const value = await response.json() as { error?: string };
      if (!response.ok) throw Object.assign(Error(value.error || 'Unable to read the pipeline.'), { status: response.status });
      return value;
    } catch (error) {
      if (controller.signal.reason === 'request-timeout') throw Error(body ? 'Request timed out. Refresh to check its saved outcome before trying again.' : 'Pipeline read timed out. Use Refresh to retry.');
      throw error;
    } finally { clearTimeout(timeout); reads.delete(controller); }
  }
  const nativeBuildStates = ['queued', 'dispatching', 'running', 'succeeded', 'failed', 'uncertain', 'cancelled'];
  const windowsBuildPage = () => page()?.name === 'desktop-app' && page()?.packageName === '@aglit-ai/desktop-app';
  function validWindowsBuildCommand(value: unknown): value is WindowsBuildCommand {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const command = value as Record<string, unknown>;
    return Object.keys(command).sort().join(',') === 'action,buildMode,deploymentTarget,deviceId,platform,requestId,sha' &&
      command.action === 'build' && command.buildMode === 'native' && command.deploymentTarget === 'guest-desktop' && command.platform === 'win' &&
      command.deviceId === 'ecc0ab8810cb1ebf' && typeof command.sha === 'string' && /^[a-f0-9]{40}$/.test(command.sha) &&
      typeof command.requestId === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(command.requestId);
  }
  function readWindowsBuildIntent() {
    try {
      const raw = sessionStorage.getItem(windowsBuildKey); if (!raw) return;
      const value = JSON.parse(raw) as WindowsBuildIntent;
      if (!value || Object.keys(value).some(key => !['command', 'state', 'reason'].includes(key)) || !validWindowsBuildCommand(value.command) ||
          !['pending', 'uncertain', 'rejected'].includes(value.state) || value.reason !== undefined && (typeof value.reason !== 'string' || value.reason.length > 500)) throw Error('intent');
      windowsBuildIntent = value;
    } catch { windowsBuildStorageAvailable = false; }
  }
  function retainWindowsBuildIntent(value?: WindowsBuildIntent) {
    windowsBuildIntent = value;
    try {
      if (value) { const raw = JSON.stringify(value); sessionStorage.setItem(windowsBuildKey, raw); if (sessionStorage.getItem(windowsBuildKey) !== raw) throw Error('intent'); }
      else sessionStorage.removeItem(windowsBuildKey);
    } catch { windowsBuildStorageAvailable = false; }
  }
  function publicWindowsBuild(value: unknown): value is NativeJob {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const job = value as NativeJob;
    return job.action === 'build' && job.buildMode === 'native' && job.deploymentTarget === 'guest-desktop' &&
      Array.isArray(job.deviceIds) && job.deviceIds.length === 1 && job.deviceIds[0] === 'ecc0ab8810cb1ebf' &&
      typeof job.id === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(job.id) &&
      typeof job.requestId === 'string' && job.requestId.length <= 128 && typeof job.sha === 'string' && /^[a-f0-9]{40}$/.test(job.sha) &&
      nativeBuildStates.includes(job.state) && Number.isSafeInteger(job.createdAt) && Number.isSafeInteger(job.updatedAt);
  }
  function matchesWindowsBuild(job: NativeJob, command: WindowsBuildCommand) {
    return publicWindowsBuild(job) && job.requestId === command.requestId && job.sha === command.sha;
  }
  async function refreshWindowsBuild() {
    windowsBuildAvailable = false;
    try {
      const [source, snapshot] = await Promise.all([api('nativeBuildSource'), api('nativeBuildJobs')]) as [NativeSource, components['schemas']['PipelineSnapshot']];
      if (!source || source.branch !== 'master' || !/^[a-f0-9]{40}$/.test(source.headSha) || !Number.isSafeInteger(source.checkedAt) ||
          !Array.isArray(source.commits) || !source.commits.some(commit => commit.sha === source.headSha) || !snapshot || !Array.isArray(snapshot.jobs) || snapshot.jobs.length > 4096) throw Error('Native build observation unavailable');
      windowsBuildSource = source; windowsBuildJobs = snapshot.jobs.filter(publicWindowsBuild).sort((a, b) => b.createdAt - a.createdAt);
      const intent = windowsBuildIntent;
      if (intent && windowsBuildJobs.some(job => matchesWindowsBuild(job, intent.command))) retainWindowsBuildIntent();
      windowsBuildAvailable = true; windowsBuildCheckedAt = Date.now(); windowsBuildError = '';
    } catch { windowsBuildError = 'Current Windows build source or job status is unavailable. Refresh before starting a build.'; }
  }
  function windowsBuildAdmission() {
    const age = windowsBuildSource ? Date.now() - windowsBuildSource.checkedAt : Infinity;
    const current = windowsBuildAvailable && Date.now() - windowsBuildCheckedAt >= 0 && Date.now() - windowsBuildCheckedAt <= 30000;
    const busy = windowsBuildJobs.some(job => ['queued', 'dispatching', 'running', 'uncertain'].includes(job.state));
    const existing = windowsBuildJobs.find(job => job.sha === windowsBuildSource?.headSha);
    const held = windowsBuildIntent && windowsBuildIntent.state !== 'rejected';
    return { current, existing, busy, allowed: current && age >= 0 && age <= 120000 && windowsBuildStorageAvailable && !needsSignIn && !busy && !existing && !held };
  }
  function renderWindowsBuild() {
    const admission = windowsBuildAdmission(), intent = windowsBuildIntent;
    const job = (intent ? windowsBuildJobs.find(value => matchesWindowsBuild(value, intent.command)) : undefined) || windowsBuildJobs[0];
    const state = !admission.current ? 'Unknown' : job ? job.state : intent?.state === 'rejected' ? 'Blocked' : intent ? 'Request outcome unknown' : 'Ready';
    const card = stageCard('Windows Desktop build · Eglit', state, windowsBuildError || intent?.reason || 'Build the shown master source on the original Windows builder. Installation, canary QA and publication remain separate.', admission.current && job?.state === 'running');
    card.setAttribute('aria-label', 'Windows Desktop native build');
    append(card, element('small', 'Selected source', 'muted'), element('code', windowsBuildSource?.headSha || 'Unavailable'));
    if (job) {
      append(card, element('p', 'Job ' + job.id), element('small', 'Job source ' + job.sha, 'muted'), element('small', 'Observed state: ' + job.state + ' · ' + date(new Date(job.updatedAt).toISOString()), 'muted'));
      if (job.blockingReason) append(card, element('p', job.blockingReason));
      if (job.error) append(card, element('p', job.error.slice(0, 500)));
    }
    if (!windowsBuildStorageAvailable) append(card, element('p', 'Request storage is unavailable. The build remains held to avoid duplicate work.'));
    else if (intent && intent.state !== 'rejected') append(card, element('p', 'Request ' + intent.command.requestId + ' is not confirmed. Refresh to inspect its saved outcome; it will not be sent again automatically.'));
    else if (admission.existing) append(card, element('p', 'This source already has a native build. Preserve its recorded outcome.'));
    else if (admission.busy) append(card, element('p', 'An existing Windows build requires settlement before another build.'));
    const build = actionButton('Build Windows Desktop', async () => {
      if (!windowsBuildPage() || !windowsBuildAdmission().allowed || !windowsBuildSource) return;
      const command: WindowsBuildCommand = { action: 'build', requestId: crypto.randomUUID(), buildMode: 'native', deploymentTarget: 'guest-desktop', platform: 'win', deviceId: 'ecc0ab8810cb1ebf', sha: windowsBuildSource.headSha };
      retainWindowsBuildIntent({ command, state: 'pending' }); render();
      if (!windowsBuildStorageAvailable) return;
      try {
        const result = await api('nativeBuildCommand', command) as { job?: NativeJob };
        if (!result?.job || !matchesWindowsBuild(result.job, command)) throw Error('Build response differs from the selected source or target');
        windowsBuildJobs = [result.job, ...windowsBuildJobs.filter(job => job.id !== result.job!.id)];
        windowsBuildAvailable = true; windowsBuildCheckedAt = Date.now(); retainWindowsBuildIntent();
      } catch (error) {
        const status = (error as { status?: number })?.status;
        const rejected = status !== undefined && [400, 404, 409].includes(status);
        retainWindowsBuildIntent({ command, state: rejected ? 'rejected' : 'uncertain', reason: rejected && error instanceof Error ? error.message.slice(0, 500) : 'The request outcome is uncertain. Refresh to inspect the backend job before another request.' });
      } finally { render(); await refresh(); }
    });
    build.disabled = !admission.allowed; append(card, build); return card;
  }
  readWindowsBuildIntent();
  function statusBadge(status: string, running = false) {
    const state = ['Ready', 'Succeeded', 'Retry completed'].includes(status) ? 'good' : ['Blocked', 'Failed', 'Needs attention', 'Retry rejected', 'Retry uncertain'].includes(status) ? 'failed' : status === 'Paused' ? 'blocked' : running ? 'running' : '';
    return element('span', status, 'status ' + state + (running ? ' stage-activity' : ''));
  }
  function stageCard(name: string, status: string, text: string, running = false) {
    const card = element('section', undefined, 'workflow-row release-stage' + (running ? ' is-running' : ''));
    card.setAttribute('aria-label', name + ': ' + status);
    append(card, element('h3', name), statusBadge(status, running));
    if (text) append(card, element('small', text, 'workflow-detail'));
    return card;
  }
  type Step = View['definition']['steps'][number];
  function stepName(step: Pick<Step, 'id' | 'name'>) {
    if (page()?.name !== 'public-api' || step.name && step.name !== step.id) return step.name || step.id;
    return ({ build: 'Build', default: 'Production', 'verify-production': 'Production verification' } as Record<string, string>)[step.id] || step.id.replace(/[-_]+/g, ' ').replace(/^./, value => value.toUpperCase());
  }
  function stageLabel(stage: string, target?: Target) { const step = target?.owner.definition.steps.find(step => step.id === stage); return stepName(step || { id: stage, name: stage }); }
  const latestAttempt = (view: View, stepId: string) => view.attempts.filter(attempt => attempt.runId === view.run?.id && attempt.stepId === stepId).sort((a, b) => b.attempt - a.attempt)[0];
  function attemptStatus(attempt?: Attempt) {
    if (!attempt) return 'Not recorded';
    if (attempt.status === 'blocked' || attempt.exitCode !== null && attempt.exitCode !== 0 || attempt.signal !== null) return 'Blocked';
    if (attempt.status === 'succeeded') return attempt.exitCode === 0 ? 'Succeeded' : 'Completed · exit not recorded';
    return { queued: 'Waiting', running: 'Running', cancelled: 'Cancelled', unknown: 'Unknown' }[attempt.status];
  }
  type LogState = { chunks: LogRead['chunks']; after: number; next: number | null; available: boolean | null; complete: boolean; truncated: boolean; pending: boolean; attempted: boolean; error: string };
  const logs = new Map<string, LogState>(), openLogs = new Set<string>(); let panelId = 0;
  function renderLogs(attempt: Attempt) {
    const key = attempt.runId + ':' + attempt.id, panel = element('div', undefined, 'step-logs');
    if (attempt.logRef === null) { const button = element('button', 'View logs'); button.disabled = true; append(panel, button, element('small', 'Logs were not recorded for this attempt.', 'muted')); return panel; }
    let state = logs.get(key);
    if (!state) {
      if (logs.size >= 16) { const oldest = logs.keys().next().value!; logs.delete(oldest); openLogs.delete(oldest); }
      state = { chunks: [], after: 0, next: null, available: null, complete: false, truncated: false, pending: false, attempted: false, error: '' }; logs.set(key, state);
    }
    const selected = state, toggle = element('button'), content = element('div'), status = element('small', '', 'muted'), output = element('pre', '', 'mono'), more = element('button');
    toggle.type = more.type = 'button'; output.tabIndex = 0; output.setAttribute('aria-label', 'Command output');
    content.id = 'step-logs-' + (++panelId); toggle.setAttribute('aria-controls', content.id); status.setAttribute('role', 'status');
    append(content, status, output, more); append(panel, toggle, content);
    const paint = () => {
      const open = openLogs.has(key); content.hidden = !open; toggle.textContent = open ? 'Hide logs' : 'View logs'; toggle.setAttribute('aria-expanded', String(open));
      status.textContent = selected.error || (selected.pending ? 'Reading logs…' : selected.available === false ? 'Logs are unavailable for this attempt.' : selected.truncated ? 'Showing a bounded log excerpt.' : selected.complete ? 'End of logs.' : selected.available ? 'More output may be available.' : '');
      output.textContent = selected.chunks.map(chunk => chunk.text).join('');
      more.textContent = selected.next !== null ? 'Load more logs' : 'Refresh logs'; more.disabled = selected.pending || selected.complete;
      toggle.disabled = selected.pending;
    };
    const load = async () => {
      if (selected.pending || needsSignIn || !visible() || selected.complete) return;
      const after = selected.after; selected.pending = true; selected.attempted = true; selected.error = ''; paint();
      try {
        const value = await api('logs', undefined, '?after=' + after, { runId: attempt.runId, attemptId: attempt.id }) as LogRead;
        if (!value || value.after !== after || !Array.isArray(value.chunks) || value.chunks.length > 256 ||
          typeof value.available !== 'boolean' || typeof value.complete !== 'boolean' || typeof value.truncated !== 'boolean' ||
          value.nextCursor !== null && (!Number.isSafeInteger(value.nextCursor) || value.nextCursor < Math.max(0, after))) throw Error('Log response could not be confirmed.');
        let cursor = after, bytes = selected.chunks.reduce((sum, chunk) => sum + chunk.text.length, 0);
        for (const chunk of value.chunks) {
          if (!Number.isSafeInteger(chunk.sequence) || chunk.sequence <= cursor || !['stdout', 'stderr'].includes(chunk.stream) || typeof chunk.text !== 'string' || chunk.text.length > 4096) throw Error('Log sequence changed. Refresh to inspect the saved attempt.');
          cursor = chunk.sequence;
          selected.chunks.push(chunk); bytes += chunk.text.length; selected.after = cursor;
          // Keep a bounded rolling tail, while allowing an incomplete server
          // excerpt to continue past an earlier truncation boundary.
          while (bytes > 262144 || selected.chunks.length > 1024) { bytes -= selected.chunks.shift()!.text.length; selected.truncated = true; }
        }
        if (value.nextCursor !== null && value.nextCursor < cursor) throw Error('Log cursor changed. Refresh to inspect the saved attempt.');
        selected.available = value.available; selected.complete = value.complete; selected.next = value.nextCursor; selected.truncated ||= value.truncated;
        if (value.nextCursor !== null) selected.after = value.nextCursor;
      } catch (error) { selected.error = error instanceof Error ? error.message : 'Logs unavailable. Refresh to retry.'; }
      finally { selected.pending = false; if (panel.isConnected) paint(); }
    };
    toggle.onclick = () => { if (openLogs.has(key)) openLogs.delete(key); else openLogs.add(key); paint(); if (openLogs.has(key) && selected.available === null) void load(); };
    more.onclick = () => { void load(); }; paint();
    if (openLogs.has(key) && !selected.attempted) queueMicrotask(() => { if (panel.isConnected) void load(); });
    return panel;
  }
  const openSteps = new Set<string>();
  function renderStep(view: Queue, step: Step, compact = false, name = stepName(step)) {
    const attempt = latestAttempt(view, step.id), current = fresh(view);
    const waiting = compact && !attempt && !view.attemptsTruncated && view.run && ['queued', 'running'].includes(view.run.status);
    const status = !current ? 'Unknown' : waiting ? 'Waiting' : attemptStatus(attempt);
    const outcome = attempt ? 'Attempt ' + attempt.attempt + (attempt.exitCode === null ? '' : ' · Exit ' + attempt.exitCode) : '';
    const text = compact ? outcome : 'Script: ' + step.script + (attempt ? ' · Attempt ' + attempt.attempt + ' · ' + (attempt.exitCode === null ? 'Exit not recorded' : 'Exit ' + attempt.exitCode) : ' · Step attempts have not been reported.');
    const card = stageCard(name, status, text, current && attempt?.status === 'running');
    if (attempt) append(card, renderLogs(attempt)); else if (!compact) append(card, element('small', 'Logs are unavailable until a command attempt is recorded.', 'muted'));
    const earlier = view.attempts.filter(value => value.runId === view.run?.id && value.stepId === step.id && value.id !== attempt?.id).sort((a, b) => b.attempt - a.attempt);
    if (earlier.length) {
      const key = view.run!.id + ':' + step.id, saved = element('details', undefined, 'workflow-detail'); saved.open = openSteps.has(key); saved.ontoggle = () => { if (saved.open) openSteps.add(key); else openSteps.delete(key); }; append(saved, element('summary', 'Earlier attempts (' + earlier.length + ')'));
      for (const previous of earlier) { const row = stageCard('Attempt ' + previous.attempt, attemptStatus(previous), previous.exitCode === null ? 'Exit not recorded' : 'Exit ' + previous.exitCode); append(row, renderLogs(previous)); append(saved, row); }
      append(card, saved);
    }
    return card;
  }
  type Stage = { name: string; command: Step; workflows: Step[] };
  function stageCommands(steps: Step[]): Stage[] {
    const stages: Stage[] = [];
    for (const step of steps) {
      const stage = stages.at(-1);
      if (stage && step.id.startsWith('verify-')) stage.workflows.push(step);
      else stages.push({ name: stepName(step), command: step, workflows: [] });
    }
    return stages;
  }
  function renderHostedPipeline(view: Queue) {
    const stages = element('section', undefined, 'stages'), source = element('section', undefined, 'source'), sourceSteps = element('div', undefined, 'release-workflow');
    const target = view.target ? { ...view.target, owner: view } : undefined;
    const commit = view.run?.sourceCommit || view.target?.sourceCommit;
    append(sourceSteps, stageCard('Source', fresh(view) && commit ? 'Ready' : 'Unknown', short(commit)));
    append(source, sourceSteps); append(stages, source);
    for (const stage of stageCommands(view.definition.steps)) {
      append(stage.command.id === 'build' ? sourceSteps : stages, renderArrow(target, stage.command.id), renderStep(view, stage.command, true, stage.name));
      if (!stage.workflows.length) continue;
      const box = element('section', undefined, 'workflows production'), heading = element('div', undefined, 'workflow-heading'), rows = element('div', undefined, 'release-workflow');
      box.setAttribute('aria-label', stage.name + ' workflows'); append(heading, element('h3', 'Workflows')); append(box, heading, rows);
      for (const workflow of stage.workflows) append(rows, renderArrow(target, workflow.id), renderStep(view, workflow, true));
      append(stages, box);
    }
    if (!view.definition.steps.length) append(stages, element('p', 'Command progress is not available yet.', 'muted'));
    return stages;
  }
  function renderSteps(view: Queue) {
    const target = view.target ? { ...view.target, owner: view } : undefined, lane = element('section', undefined, 'platform-lane');
    lane.setAttribute('aria-label', view.definition.name + ' pipeline'); append(lane, element('h2', view.definition.name, 'platform-name'));
    append(lane, element('small', 'Source ' + short(view.run?.sourceCommit || view.target?.sourceCommit), 'muted'));
    if (view.attemptsTruncated) append(lane, element('small', 'Older command attempts are unavailable in this bounded run record.', 'muted'));
    if (reportCurrent(view) && !view.available) append(lane, element('p', 'This pipeline is not configured on the original runner.', 'muted'));
    if (!view.definition.steps.length) {
      append(lane, element('p', 'The runner has not reported command step metadata.', 'muted'));
      if (view.gates.length) {
        const settings = element('details'); append(settings, element('summary', 'Progression settings'));
        for (const gate of view.gates) { const row = element('div', undefined, 'workflow-row'); append(row, element('span', gate.stage), renderArrow(target, gate.stage)); append(settings, row); }
        append(lane, settings);
      }
    }
    for (const step of view.definition.steps) {
      append(lane, renderArrow(target, step.id));
      append(lane, renderStep(view, step));
    }
    return lane;
  }
  type HistoryState = { runs: Run[]; next: string | null; pending: boolean; loaded: boolean; error: string };
  const histories = new Map<string, HistoryState>(), runDetails = new Map<string, RunDetail>(), openHistory = new Set<string>(), openRuns = new Set<string>();
  function renderHistory(view: Queue) {
    const id = view.definition.id, box = element('details', undefined, 'saved-workflows'); box.open = openHistory.has(id);
    append(box, element('summary', view.definition.name + ' · Run history'));
    let state = histories.get(id); if (!state) { state = { runs: [], next: null, pending: false, loaded: false, error: '' }; histories.set(id, state); }
    const selected = state, rows = element('div'), status = element('p', '', 'muted'), more = element('button', 'Load run history'); append(box, status, rows, more);
    const paint = () => {
      status.textContent = selected.error || (selected.pending ? 'Reading run history…' : selected.loaded && !selected.runs.length ? 'No saved runs are available.' : '');
      more.disabled = selected.pending; more.hidden = selected.loaded && selected.next === null; more.textContent = selected.loaded ? 'Load more runs' : 'Load run history'; rows.replaceChildren();
      for (const run of selected.runs) {
        const row = element('details'), summary = element('summary', short(run.sourceCommit) + ' · ' + run.status + ' · ' + date(run.startedAt || run.createdAt)); row.open = openRuns.has(run.id); row.ontoggle = () => { if (row.open) openRuns.add(run.id); else openRuns.delete(run.id); }; append(row, summary);
        const content = element('div'), read = element('button', 'View step attempts'); append(row, content, read); append(rows, row);
        const show = (value: RunDetail) => {
          content.replaceChildren();
          if (value.attemptsTruncated) append(content, element('p', 'Older command attempts are unavailable in this bounded run record.', 'muted'));
          for (const step of value.steps) {
            const attempts = value.attempts.filter(attempt => attempt.stepId === step.id).sort((a, b) => a.attempt - b.attempt);
            if (!attempts.length) append(content, stageCard(stepName(step), 'Not recorded', 'Script: ' + step.script + ' · No command attempt was recorded.'));
            for (const attempt of attempts) {
              const card = stageCard(stepName(step), attemptStatus(attempt), 'Script: ' + step.script + ' · Attempt ' + attempt.attempt + ' · ' + (attempt.exitCode === null ? 'Exit not recorded' : 'Exit ' + attempt.exitCode));
              append(card, renderLogs(attempt)); append(content, card);
            }
          }
          read.hidden = true;
        };
        const saved = runDetails.get(run.id); if (saved) show(saved);
        read.onclick = async () => {
          if (needsSignIn || !visible()) return;
          read.disabled = true;
          try { const value = await api('run', undefined, '', { runId: run.id }) as RunDetail; if (value.run.id !== run.id || value.run.pipelineId !== id || !Array.isArray(value.attempts) || value.attempts.some(attempt => attempt.runId !== run.id)) throw Error('Saved run could not be confirmed.'); if (runDetails.size >= 32) runDetails.delete(runDetails.keys().next().value!); runDetails.set(run.id, value); if (row.isConnected) show(value); }
          catch (error) { content.textContent = error instanceof Error ? error.message : 'Run history unavailable.'; }
          finally { read.disabled = false; }
        };
      }
    };
    const load = async () => {
      if (selected.pending || needsSignIn || !visible() || selected.loaded && selected.next === null) return;
      selected.pending = true; selected.error = ''; paint();
      try {
        const query = '?pipelineId=' + encodeURIComponent(id) + '&limit=20' + (selected.next ? '&cursor=' + encodeURIComponent(selected.next) : '');
        const value = await api('runs', undefined, query) as RunList;
        if (value.pipelineId !== id || !Array.isArray(value.runs) || value.runs.some(run => run.pipelineId !== id)) throw Error('Run history could not be confirmed.');
        for (const run of value.runs) if (!selected.runs.some(saved => saved.id === run.id)) selected.runs.push(run);
        selected.runs = selected.runs.slice(-100); selected.next = value.nextCursor; selected.loaded = true;
      } catch (error) { selected.error = error instanceof Error ? error.message : 'Run history unavailable.'; }
      finally { selected.pending = false; if (box.isConnected) paint(); }
    };
    box.ontoggle = () => { if (box.open) { openHistory.add(id); if (!selected.loaded) void load(); } else openHistory.delete(id); };
    more.onclick = () => { void load(); }; paint(); return box;
  }
  type ArchiveState = { items: ArchivedHistory['items']; readAt: string | null; next: string | null; loaded: boolean; pending: boolean; error: string };
  const archives = new Map<string, ArchiveState>(), openArchives = new Set<string>();
  function renderArchivedHistory(packageName: string) {
    const box = element('details', undefined, 'saved-workflows'); box.open = openArchives.has(packageName);
    append(box, element('summary', 'Archived history'));
    let state = archives.get(packageName);
    if (!state) { state = { items: [], readAt: null, next: null, loaded: false, pending: false, error: '' }; archives.set(packageName, state); }
    const selected = state, status = element('p', '', 'muted'), rows = element('div'), more = element('button'); append(box, status, rows, more);
    const paint = () => {
      status.textContent = selected.error || (selected.pending ? 'Reading archived history…' : selected.loaded && !selected.items.length ? selected.next ? 'No matching records on this page. Older records may be available.' : 'No archived records are available.' : selected.readAt ? 'Saved records · Read ' + date(selected.readAt) : '');
      rows.replaceChildren();
      for (const item of selected.items) {
        const row = element('section', undefined, 'workflow-row'), button = element('button', 'View logs'); button.disabled = true;
        append(row, element('strong', item.name), statusBadge(item.status === 'blocked' ? 'Blocked' : item.status), element('small', short(item.sourceCommit || undefined) + ' · ' + date(item.updatedAt), 'workflow-detail'), button, element('small', 'Command exit codes and logs were not recorded with this saved record.', 'workflow-detail')); append(rows, row);
      }
      more.textContent = selected.loaded ? 'Load older records' : 'Load archived history'; more.disabled = selected.pending; more.hidden = selected.loaded && selected.next === null;
    };
    const load = async () => {
      if (selected.pending || needsSignIn || !visible() || selected.loaded && selected.next === null) return;
      selected.pending = true; selected.error = ''; paint();
      try {
        const value = await api('archived', undefined, '?packageName=' + encodeURIComponent(packageName) + (selected.next ? '&cursor=' + encodeURIComponent(selected.next) : '')) as ArchivedHistory;
        if (value.packageName !== packageName || !Array.isArray(value.items) || value.items.length > 100 || value.items.some(item => item.logsAvailable !== false)) throw Error('Archived history could not be confirmed.');
        for (const item of value.items) if (!selected.items.some(previous => previous.id === item.id)) selected.items.push(item);
        selected.items = selected.items.slice(-100); selected.readAt = value.readAt; selected.next = value.nextCursor; selected.loaded = true;
      } catch (error) { selected.error = error instanceof Error ? error.message : 'Archived history unavailable.'; }
      finally { selected.pending = false; if (box.isConnected) paint(); }
    };
    box.ontoggle = () => { if (box.open) { openArchives.add(packageName); if (!selected.loaded) void load(); } else openArchives.delete(packageName); };
    more.onclick = () => { void load(); }; paint(); return box;
  }
  function renderArrow(target: Target | undefined, stage: string) {
    const queue = target?.owner, gate = target && queue?.gates.find(value => value.targetId === target.id && value.stage === stage), value = gate?.value;
    const known = fresh(queue) && gate?.available && value;
    const action = (value?.enabled === false ? 'Enable' : 'Disable') + ' progression into ' + stageLabel(stage, target);
    const toggle = actionButton('↓', async () => {
      if (!queue || !target || !fresh(queue) || !gate?.available || !value) throw Error('Refresh the progression setting before editing.');
      const saved = await api('packageCdGate', { key: queue.key, targetId: target.id, stage, expectedRevision: value.revision, enabled: !value.enabled }) as Gate;
      requested.set(gateId(queue.key, saved), { gate: saved, requestedAt: Date.now() });
      queue.gates = queue.gates.map(item => item.targetId === saved.targetId && item.stage === saved.stage ? saved : item);
      render(); await refresh();
    }, { before: () => { message.textContent = ''; }, onError: error => { message.textContent = error instanceof Error ? error.message : 'Unable to update progression.'; } });
    toggle.className = 'stage-arrow ' + (known ? value.enabled ? 'enabled' : 'disabled' : 'unavailable');
    toggle.disabled = !known || needsSignIn;
    toggle.setAttribute('aria-label', known ? action : stageLabel(stage, target) + ' progression unavailable');
    if (known) toggle.setAttribute('aria-pressed', String(value.enabled));
    toggle.title = known ? action + '. A command already running will finish.' : 'No current progression setting is available.';
    return toggle;
  }
  function retryKey(target: Target) {
    return ['pipeline-package-retry', target.owner.key, target.id, target.sourceCommit, target.stage, target.failedAt].join(':');
  }
  function retainedRetry(target: Target) {
    const key = retryKey(target), saved = retrySubmissions.get(key);
    if (saved) return saved;
    try {
      const value = JSON.parse(sessionStorage.getItem(key) || 'null') as RetrySubmission | null;
      const request = value?.request;
      if (request?.action === 'retry' && request.targetId === target.id && request.sourceCommit === target.sourceCommit && request.stage === target.stage && request.failedAt === target.failedAt && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(request.requestId) && (value?.state === 'pending' || value?.state === 'uncertain')) {
        retrySubmissions.set(key, value); return value;
      }
    } catch {}
    return undefined;
  }
  function retainRetry(target: Target, value: RetrySubmission) {
    const key = retryKey(target); retrySubmissions.set(key, value);
    try { sessionStorage.setItem(key, JSON.stringify(value)); } catch {}
  }
  function renderRecovery(target: Target) {
    if (target.buildCurrent && ['preparing','blocked'].includes(target.buildCurrent.status)) return undefined;
    const queue = target.owner, entry = queue.recoveries.find(value => value.targetId === target.id);
    const retained = retainedRetry(target), request = entry?.request;
    const selectionMatches = request?.sourceCommit === target.sourceCommit && request?.stage === target.stage && request?.failedAt === target.failedAt;
    const selectedRequest = selectionMatches ? request : retained?.request;
    const failed = ['attention', 'build-failed'].includes(target.phase) && Boolean(target.sourceCommit && target.stage && target.failedAt);
    const observedRequest = selectedRequest || (!failed && request?.sourceCommit === target.sourceCommit ? request : undefined);
    const native = observedRequest && target.recovery?.requestId === observedRequest.requestId ? target.recovery : undefined;
    if (!failed && !native && !selectedRequest) return undefined;
    const uncertain = native?.status === 'blocked' && ['interrupted', 'publication-unconfirmed', 'reconciliation-unavailable'].includes(native.reason || '');
    const status = !fresh(queue) ? 'Retry status unknown' : native ? native.status === 'running' ? 'Retry running' : native.status === 'deferred' ? 'Retry waiting' : native.status === 'completed' ? 'Retry completed' : uncertain ? 'Retry uncertain' : 'Retry rejected' : retained?.state === 'uncertain' ? 'Retry uncertain' : selectedRequest ? 'Retry pending' : 'Failed stage';
    const reasons = { 'publication-unconfirmed': 'The previous publication is not confirmed. The runner will preserve it for reconciliation.', 'native-work-active': 'Work from the previous attempt is still active. Retry will preserve that work.', 'reconciliation-unavailable': 'The original publication could not be checked. Refresh after reconciliation is available.', interrupted: 'The original runner stopped before a retry outcome was recorded. Inspect the retained outcome before another request.', 'stale-state': 'The failed stage changed before this request was admitted.', 'source-changed': 'The original source checkout changed before this request was admitted.', 'configuration-changed': 'The original builder configuration changed before this request was admitted.', 'retry-failed': 'The retry failed. The original build and remaining stages are retained.' };
    const text = !fresh(queue) ? 'Refresh for current retry status.' : native?.status === 'blocked' ? native.reason ? reasons[native.reason] : 'The original runner rejected the retry.' : native?.status === 'completed' ? 'The retry finished. The release stages show the actual outcome.' : native?.status === 'deferred' ? 'The retry is waiting for the existing progression and capacity checks.' : native?.status === 'running' ? 'The original runner is retrying the selected failed stage.' : retained?.state === 'uncertain' ? 'The request outcome is uncertain. Refresh to inspect the saved request; no request will be replayed automatically.' : selectedRequest ? 'Waiting for the original runner. Existing progression settings still apply.' : (target.recoverySupported !== true || target.recoveryVersion !== 2) ? 'Retry unavailable until the original runner updates.' : 'Retry the original failed stage with its retained source and build.';
    const kind = target.stage === 'build' ? 'build' : 'step';
    const card = stageCard(pipelineLabel(queue) + ' · ' + (target.stage ? stageLabel(target.stage, target) : 'Recovery'), status, text, fresh(queue) && native?.status === 'running');
    card.setAttribute('role', 'status');
    const requestedAt = native?.requestedAt || (selectionMatches ? request?.requestedAt : undefined);
    if (requestedAt) append(card, element('small', 'Requested ' + date(requestedAt), 'muted'));
    if (failed) {
      append(card, element('small', stageLabel(target.stage!, target) + ' · ' + short(target.sourceCommit) + ' · Failed ' + date(target.failedAt!), 'muted'));
    }
    if (failed && target.recoverySupported === true && target.recoveryVersion === 2) {
      const retry = actionButton('Retry ' + kind, async () => {
        if (retainedRetry(target) || !fresh(queue) || (target.recoverySupported !== true || target.recoveryVersion !== 2) || !entry?.available || selectionMatches || native?.status === 'running') return;
        const request: RetrySelection = { action: 'retry', requestId: crypto.randomUUID(), targetId: target.id, sourceCommit: target.sourceCommit!, stage: target.stage!, failedAt: target.failedAt! };
        retainRetry(target, { request, state: 'pending' }); message.textContent = ''; render();
        try {
          const saved = await api('packageCdRecovery', { key: queue.key, ...request }) as RecoveryEntry;
          if (!saved?.available || saved.targetId !== target.id || saved.request?.requestId !== request.requestId) throw Error('The retry request could not be confirmed.');
          queue.recoveries = [...queue.recoveries.filter(value => value.targetId !== target.id), saved];
        } catch {
          retainRetry(target, { request, state: 'uncertain' });
        } finally { render(); await refresh(); }
      });
      retry.disabled = !fresh(queue) || needsSignIn || (target.recoverySupported !== true || target.recoveryVersion !== 2) || !entry?.available || Boolean(selectedRequest) || native?.status === 'running';
      append(card, retry);
      if (target.recoverySupported === true && !entry?.available) append(card, element('small', 'Retry request status is unavailable. Refresh before requesting recovery.', 'muted'));
    }
    return card;
  }
  function buildKey(target: Target) {
    return ['pipeline-package-new-build',target.owner.key,target.id,target.retainedFailure?.sourceCommit || target.sourceCommit].join(':');
  }
  function retainedBuild(target: Target): BuildSubmission | undefined {
    const key=buildKey(target), saved=buildSubmissions.get(key); if(saved)return saved;
    try {
      const value=JSON.parse(sessionStorage.getItem(key)||'null') as BuildSubmission | null, request=value?.request;
      if(request?.action==='build-current'&&request.targetId===target.id&&request.sourceCommit===(target.retainedFailure?.sourceCommit||target.sourceCommit)&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(request.requestId)&&(value?.state==='pending'||value?.state==='uncertain')){buildSubmissions.set(key,value);return value;}
    } catch {}
    return undefined;
  }
  function retainBuild(target: Target,value: BuildSubmission) {
    const key=buildKey(target);buildSubmissions.set(key,value);try{sessionStorage.setItem(key,JSON.stringify(value));}catch{}
  }
  function renderNewBuild(target: Target) {
    const queue=target.owner, entry=queue.builds.find(value=>value.targetId===target.id), native=target.buildCurrent;
    const retained=retainedBuild(target), request=entry?.request || retained?.request, source=target.buildCurrentSource;
    if(!source&&!native&&!request)return undefined;
    const sourceAge=source?Date.now()-Date.parse(source.checkedAt):Infinity;
    const canBuild=fresh(queue)&&sourceAge>=0&&sourceAge<=120000&&entry?.available&&['attention','build-failed'].includes(target.phase)&&Boolean(target.sourceCommit&&target.stage&&target.failedAt);
    const reasons={'interrupted':'Source preparation stopped before its outcome was recorded. Inspect the retained attempt; it will not be recreated automatically.','stale-state':'The held occurrence changed before admission.','source-changed':'Master or the held source changed before admission.','configuration-changed':'The original target configuration changed.','preparation-failed':'Source preparation could not be admitted. The owned attempt and held occurrence are preserved.','native-work-active':'Work from the previous occurrence is still active.','reconciliation-unavailable':'Native activity could not be inspected safely.'};
    const text=!fresh(queue)?'Refresh for current new-build status.':native?.status==='blocked'?reasons[native.reason!]:native?.status==='completed'?'The new source completed its configured stages. Normal continuous deployment now uses its separate checkout.':native?.status==='active'?'The new source is admitted. The workflow above shows its actual build and release progress.':native?.status==='preparing'?'The original runner is preparing a separate source checkout.':retained?.state==='uncertain'?'The request outcome is uncertain. Refresh to inspect the saved intent; it will not be replayed automatically.':request?'Waiting for the original runner to admit this distinct source.':'Start a distinct build at the displayed master commit. The held occurrence and its saved artifact remain unchanged; existing progression settings apply.';
    const card=stageCard(pipelineLabel(queue)+' · New build',!fresh(queue)?'Unknown':native?.status==='completed'?'First cycle completed':native?.status==='active'?'Active':native?.status==='preparing'?'Preparing':native?.status==='blocked'?'Held':request?'Pending':canBuild?'Available':'Unavailable',text,fresh(queue)&&native?.status==='preparing');
    card.setAttribute('role','status');
    append(card,element('small','Source '+short(native?.sourceCommit||request?.buildSourceCommit||source?.sourceCommit),'muted'));
    if(!native){
      const button=actionButton('New build',async()=>{
        if(!canBuild||request||retainedBuild(target)||needsSignIn)return;
        const selected: BuildSelection={requestId:crypto.randomUUID(),action:'build-current',targetId:target.id,sourceCommit:target.sourceCommit!,stage:target.stage!,failedAt:target.failedAt!,buildSourceCommit:source!.sourceCommit};
        retainBuild(target,{request:selected,state:'pending'});render();
        try{
          const saved=await api('packageCdBuild',{key:queue.key,...selected}) as BuildEntry;
          if(!saved?.available||saved.targetId!==target.id||saved.request?.requestId!==selected.requestId)throw Error('New build request unconfirmed');
          queue.builds=[...queue.builds.filter(value=>value.targetId!==target.id),saved];
        }catch{retainBuild(target,{request:selected,state:'uncertain'});}finally{render();await refresh();}
      });
      button.disabled=!canBuild||needsSignIn||Boolean(request);append(card,button);
    }
    if(target.retainedFailure){
      const held=target.retainedFailure, history=element('details'), summary=element('summary','Retained failed occurrence · '+short(held.sourceCommit));
      append(history,summary,element('p',stageLabel(held.stage, target)+' · '+date(held.failedAt)+' · '+held.phase+'. Its outcome remains held; this new build does not retry or complete it.','muted'),element('small','Completed stages: '+(held.completedStages.map(stage => stageLabel(stage, target)).join(', ')||'None'),'muted'));append(card,history);
    }
    return card;
  }
  function pipelineState(selected: PipelinePageRoute) {
    const views = pipelines.filter(view => view.definition.packageName === selected.packageName), blockers: string[] = [];
    const targets = views.flatMap(view => view.target ? [{ ...view.target, owner: view }] : []);
    let setup = !views.length, failed = false;
    if (!readAvailable) blockers.push('Current pipeline status is unavailable.');
    if (!views.length) blockers.push('The original runner has not reported this pipeline configuration.');
    for (const view of views) {
      const name = view.definition.name;
      if (!reportCurrent(view)) { blockers.push(name + ': current run progress is unknown.'); continue; }
      if (!view.available) { setup = true; blockers.push(name + ': pipeline configuration is missing on the original runner.'); continue; }
      if (!view.definition.steps.length) { setup = true; blockers.push(name + ': step configuration is unavailable.'); }
      if (view.status === 'blocked' || view.definition.steps.some(step => attemptStatus(latestAttempt(view, step.id)) === 'Blocked')) { failed = true; blockers.push(name + ': a command is blocked.'); }
      if (view.status === 'unknown') blockers.push(name + ': current run progress is unknown.');
      if (!view.run) blockers.push(name + ': native run identity has not been reported.');
      for (const step of view.definition.steps) {
        const gate = view.gates.find(value => value.targetId === view.targetId && value.stage === step.id);
        if (!gate?.available || !gate.value) blockers.push(name + ': ' + (step.name || step.id) + ' progression is unavailable.');
        else if (!gate.value.enabled) blockers.push(name + ': ' + (step.name || step.id) + ' progression is disabled.');
      }
    }
    return { views, targets, blockers, label: blockers.length ? failed ? 'Blocked' : setup ? 'Setup needed' : 'Blocked' : 'Continuous deployment', style: blockers.length ? 'blocked' : 'good' };
  }
  function cdBadge(selected: PipelinePageRoute) { const state = pipelineState(selected), badge = element('span', state.label, 'status cd-badge ' + state.style); badge.title = state.blockers.join(' ') || 'All configured command progressions are enabled.'; return badge; }
  function render() {
    const selected = page(); list.hidden = Boolean(selected); detail.hidden = !selected;
    title.textContent = selected?.name || 'Pipelines'; back.hidden = !selected; separator.hidden = !selected;
    description.textContent = selected?.description || ''; description.hidden = !selected?.description; refreshButton.hidden = false; badge.hidden = !selected;
    list.replaceChildren(); detail.replaceChildren();
    if (!selected) {
      const nav = element('nav', undefined, 'pipeline-list'); nav.setAttribute('aria-label', 'Pipelines');
      for (const route of pageRoutes) { const link = element('a', undefined, 'list-row'); link.href = 'https://pipelines.aglit.ai' + route.path; const copy = element('span', undefined, 'pipeline-copy'); append(copy, element('strong', route.name), element('small', route.description, 'pipeline-description')); const arrow = element('span', '→', 'list-arrow'); arrow.setAttribute('aria-hidden', 'true'); append(link, copy, cdBadge(route), arrow); append(nav, link); }
      append(list, nav); return;
    }
    const { views, targets, blockers, label, style } = pipelineState(selected); badge.textContent = label; badge.title = blockers.join(' '); badge.className = 'status cd-badge ' + style;
    if (windowsBuildPage()) append(detail, renderWindowsBuild());
    if (blockers.length) { const reasons = element('ul', undefined, 'muted'); reasons.setAttribute('aria-label', 'Continuous deployment blockers'); for (const reason of blockers) append(reasons, element('li', reason)); append(detail, reasons); }
    if (selected.name === 'public-api' && views.length === 1) append(detail, renderHostedPipeline(views[0]));
    else {
      const flow = element('section', undefined, views.length > 1 ? 'platform-flow' : 'source');
      const commits = [...new Set(views.map(view => view.run?.sourceCommit || view.target?.sourceCommit).filter(Boolean))];
      append(flow, stageCard('Source', views.length && views.every(view => fresh(view) && (view.run?.sourceCommit || view.target?.sourceCommit)) ? 'Ready' : 'Unknown', commits.length === 1 ? short(commits[0]) : 'Source identities are reported separately for each pipeline.'));
      const branches = element('div', undefined, views.length > 1 ? 'platform-branches' : 'release-workflow');
      for (const view of views) { append(detail, element('p', view.definition.name + ' · ' + (view.reportedAt ? (fresh(view) ? 'Reported ' : 'Last reported · current progress unknown · ') + date(view.reportedAt) : 'Current run status has not been reported.'), 'muted')); append(branches, renderSteps(view)); }
      append(flow, branches); append(detail, flow);
    }
    for (const target of targets) { const recovery = renderRecovery(target); if (recovery) append(detail, recovery); const build = renderNewBuild(target); if (build) append(detail, build); }
    for (const view of views) append(detail, renderHistory(view));
    if (selected.packageName) append(detail, renderArchivedHistory(selected.packageName));
  }
  function schedule() { clearTimeout(timer); if (visible() && !needsSignIn) timer = setTimeout(() => { void refresh(); }, 15000); }
  async function refresh() {
    if (pending || !visible() || needsSignIn) return;
    pending = true; refreshButton.disabled = true; sync.textContent = 'Updating…';
    try {
      const [readModel] = await Promise.allSettled([api('pipelines'), windowsBuildPage() ? refreshWindowsBuild() : Promise.resolve()]);
      if (readModel.status !== 'fulfilled') throw readModel.reason;
      const value = readModel.value as ReadModel;
      if (!visible()) return;
      if (!value || !Array.isArray(value.pipelines)) throw Error('Pipeline response is unavailable.');
      pipelines = value.pipelines.map(view => ({ ...view, key: view.reportKey, gates: view.gates.map(gate => observedGate(view.reportKey, gate)) })); readAvailable = true;
      message.textContent = ''; sync.textContent = 'Updated ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); render();
    } catch (error) { if (visible()) { readAvailable = false; message.textContent = error instanceof Error ? error.message : 'Pipelines unavailable.'; sync.textContent = 'Current status unavailable'; render(); } }
    finally { pending = false; refreshButton.disabled = false; schedule(); }
  }
  function navigate() { stopReads(); canonicalize(); render(); void refresh(); }
  refreshButton.onclick = () => { histories.clear(); runDetails.clear(); archives.clear(); logs.clear(); void refresh(); };
  window.addEventListener('hashchange', navigate); window.addEventListener('popstate', navigate);
  document.addEventListener('visibilitychange', () => { if (visible()) void refresh(); else stopReads(); });
  window.addEventListener('pagehide', () => { active = false; stopReads(); });
  window.addEventListener('pageshow', () => { active = true; void refresh(); }); navigate();
}
