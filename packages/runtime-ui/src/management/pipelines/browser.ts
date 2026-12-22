import type { components } from '@aglit-ai/types/generated/public-api-types';
import { buildEmployeeChatPath } from '@aglit-ai/types';
import type { managementComponents } from '../../../../shared-ui/src/management/index';
import type { PipelinePageRoute, PipelineRunnerActivityView } from './contracts';
import { proofDeviceId, proofImageReference, readPipelineProof } from './proof';
import { pipelineStageComponents } from './stage-components';

/** Pipelines display native runs and command attempts; controls retain their existing CAS boundary. */
export function pipelineBrowser(pageRoutes: PipelinePageRoute[], management: typeof managementComponents, scope: Document | ShadowRoot = document,
  proof = { readPipelineProof, proofImageReference, proofDeviceId }, stageComponents = pipelineStageComponents) {
  const { readPipelineProof: readProof, proofImageReference: imageReference, proofDeviceId: validDeviceId } = proof;
  type PipelineView = components['schemas']['PipelineView'];
  // A commit becomes a stage candidate when its predecessors succeeded, or when a person bypassed the workflow.
  type Candidate = { sourceCommit: string; subject: string; runId: string; origin: 'progressed' | 'bypass'; recordedAt: string;
    requestedBy?: string; reason?: string; deployments?: Array<{ runId: string; status: string; startedAt?: string; completedAt?: string; requestedBy?: string }> };
  type View = PipelineView & { waitReason?: string; management?: PipelineView['management'] & { canCancelStep?: boolean; openRunIds?: string[];
    stageCandidates?: Record<string, Candidate[]>; stageDeployed?: Record<string, { sourceCommit: string; runId: string; completedAt: string }> } };
  type RefreshOptions = { signal?: AbortSignal; onProgress?: (value: unknown) => void };
  type Remote = {
    api(name:string,body?:unknown,query?:string,parameters?:Record<string,string>,options?:RefreshOptions):Promise<{handled:boolean;value?:unknown}>;
    pageRoutes?():PipelinePageRoute[];
    chatUrl?(employeeId: string, sessionId: string, deviceId: string): string;
    employeeName?(employeeId: string): string | undefined;
    deviceName?(deviceId: string): string | undefined;
  };
  const listeners: Array<() => void> = [];
  const listen = (name: string, listener: EventListener) => {
    window.addEventListener(name, listener);
    listeners.push(() => window.removeEventListener(name, listener));
  };
  const remote = () => (window as unknown as {aglitPipelineRemote?:Remote}).aglitPipelineRemote;
  type ReadModel = components['schemas']['PipelineReadModel'] & {
    runnerActivity?: PipelineRunnerActivityView[];
  };
  type Run = components['schemas']['PipelineRun'];
  type Attempt = components['schemas']['PipelineStepAttempt'];
  type RunList = components['schemas']['PipelineRunList'];
  type RunDetail = components['schemas']['PipelineRunDetail'];
  type LogRead = components['schemas']['PipelineLogRead'];
  type Queue = View & { key: View['reportKey'] };
  const { element, append, actionButton, confirmDialog } = management(scope instanceof Document ? scope.body : scope);
  const list = scope.querySelector<HTMLElement>('#pipeline-list')!;
  const detail = scope.querySelector<HTMLElement>('#pipeline-detail')!;
  const title = scope.querySelector<HTMLElement>('#pipeline-title')!;
  const back = scope.querySelector<HTMLAnchorElement>('#pipeline-back')!;
  const separator = scope.querySelector<HTMLElement>('#pipeline-breadcrumb-separator')!;
  const description = scope.querySelector<HTMLElement>('#pipeline-description')!;
  const badge = scope.querySelector<HTMLElement>('#cd-badge')!;
  const message = scope.querySelector<HTMLElement>('#message')!;
  let pipelines: Queue[] = [], readAvailable = false, active = true, pending = false, needsSignIn = false;
  let runnerActivity: PipelineRunnerActivityView[] = [];
  let accessRevision = 0, refreshAfterConnection = false;
  let lastRefreshFinishedAt = 0;
  const reads = new Set<AbortController>();
  const proofUrls = new Set<string>();
  function clearProofUrls() { for (const url of proofUrls) URL.revokeObjectURL(url); proofUrls.clear(); }
  const visible = () => active && document.visibilityState === 'visible';
  type PipelineLink = { pipelineId: string; runId: string } &
    ({ attemptId: string; nodeKey?: never } | { nodeKey: string; attemptId?: never });
  const readNotifiedTarget = (): PipelineLink | null => {
    const params = new URLSearchParams(window.location.search);
    const deviceId = params.get('pipelineDeviceId') ?? params.get('deviceId'), pipelineId = params.get('pipelineId');
    const runId = params.get('pipelineRunId'), attemptId = params.get('pipelineAttemptId');
    const identifier = (value: string | null): value is string =>
      Boolean(value && /^[A-Za-z0-9._:-]{1,200}$/.test(value));
    if (!validDeviceId(deviceId) || !identifier(pipelineId) || !identifier(runId)) return null;
    const target = { pipelineId: 'device:' + deviceId + ':' + pipelineId, runId };
    if (identifier(attemptId)) return { ...target, attemptId };
    const nodeKey = params.get('pipelineNodeKey');
    return nodeKey && nodeKey.length <= 200 && /^[A-Za-z0-9._:-]+(?:\/[A-Za-z0-9._:-]+)*$/.test(nodeKey)
      ? { ...target, nodeKey } : null;
  };
  let notifiedTarget = readNotifiedTarget();
  let revealedStage: PipelineLink | null = null;
  let selectedPage: string | null = notifiedTarget?.pipelineId ?? null;
  const pageKey = (route: PipelinePageRoute) => route.pipelineId || route.packageName || route.name;
  const page = () => pageRoutes.find(route => pageKey(route) === selectedPage);
  const short = (sha?: string) => sha?.slice(0, 12) || 'Not reported';
  const date = (value: string) => new Date(value).toLocaleString();
  function runnerDuration(row: PipelineRunnerActivityView) {
    const start = Date.parse(row.startedAt ?? '');
    const end = row.status === 'running' && row.executionStarted ? Date.now() : Date.parse(row.completedAt ?? '');
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start ||
        (row.status !== 'running' && !row.closureConfirmed)) return undefined;
    return elapsed(end - start);
  }
  function elapsed(milliseconds: number) {
    const seconds = Math.floor(milliseconds / 1000);
    if (seconds < 60) return seconds ? `${seconds}s` : '<1s';
    return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
  }
  function attemptDuration(attempt?: Attempt) {
    const start = Date.parse(attempt?.startedAt ?? '');
    const end = attempt?.status === 'running' ? Date.now() : Date.parse(attempt?.completedAt ?? '');
    return Number.isFinite(start) && Number.isFinite(end) && end >= start ? elapsed(end - start) : undefined;
  }
  const reportCurrent = (queue?: Queue) => {
    const age = queue?.reportedAt ? Date.now() - Date.parse(queue.reportedAt) : Infinity;
    return readAvailable && age >= 0 && age <= Math.max(120000, (queue?.intervalSeconds ?? 60) * 3000);
  };
  const fresh = (queue?: Queue) => Boolean(queue?.available) && reportCurrent(queue);
  function stopReads() { for (const read of reads) read.abort(); reads.clear(); }
  async function api(name: string, body?: unknown, query = '', parameters: Record<string, string> = {}, options?: RefreshOptions): Promise<unknown> {
    // A write invalidates any status sweep already in flight. Its late snapshots
    // must not restore controls after the action marks the read model stale.
    if (body) { stopReads(); markReadModelStale(); }
    const revision = accessRevision;
    const delegated = await remote()?.api(name, body, query, parameters, { ...options, onProgress: value => {
      if (active && revision === accessRevision && !options?.signal?.aborted) options?.onProgress?.(value);
    } });
    if (revision !== accessRevision) throw Error('Employee access changed. Refresh to read current pipelines.');
    if (delegated?.handled) return delegated.value;
    throw Error('Pipeline device access is unavailable. Refresh to retry.');
  }

  const { statusBadge, stageCard } = stageComponents({ element, append });
  type Step = View['definition']['steps'][number] & { promoted?: boolean; commandState?: string; waitReason?: string; cancellationRequested?: boolean; needs?: readonly string[] };
  function renderTargetMetadata(view: Queue, stageId: string) {
    const rows = element('dl', undefined, 'target-metadata');
    for (const item of view.definition.targetMetadata ?? []) {
      if (item.stageId !== stageId) continue;
      const value = element('dd'); let url: URL | undefined;
      try { if (item.url) { const parsed = new URL(item.url); if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) url = parsed; } } catch { /* Invalid links remain plain text. */ }
      if (url) { const link = element('a', item.text); link.href = url.href; link.target = '_blank'; link.rel = 'noopener noreferrer'; append(value, link); }
      else value.textContent = item.text;
      append(rows, element('dt', item.label), value);
    }
    return rows;
  }
  function stepName(step: Pick<Step, 'id' | 'name'>) {
    if (page()?.name !== 'public-api' || step.name && step.name !== step.id) return step.name || step.id;
    return ({ build: 'Build', production: 'Production', default: 'Production', 'verify-production': 'Production verification' } as Record<string, string>)[step.id] || step.id.replace(/[-_]+/g, ' ').replace(/^./, value => value.toUpperCase());
  }
  const latestAttempt = (view: View, stepId: string) => view.attempts.filter(attempt => attempt.runId === view.run?.id && attempt.stepId === stepId).sort((a, b) => b.attempt - a.attempt)[0];
  function attemptStatus(attempt?: Attempt) {
    if (!attempt) return 'Not recorded';
    if (attempt.historicalOnly && attempt.closureConfirmed !== true) return 'Unknown';
    if (attempt.status === 'skipped') return 'Skipped';
    if (attempt.status === 'queued' && attempt.closureConfirmed && typeof attempt.resultPreview === 'string') return 'Pending';
    // The task runtime can report terminal state while its provider owner still
    // runs. Only the pipeline attempt's confirmed observation closes this step.
    if (attempt.task) return ({queued:'Queued',running:'Running',succeeded:'Success',blocked:'Failed',cancelled:'Cancelled',unknown:'Unknown'} as const)[attempt.status];
    if (attempt.status === 'cancelled') return 'Cancelled';
    if (attempt.status === 'blocked' || attempt.exitCode !== null && attempt.exitCode !== 0 || attempt.signal !== null) return 'Failed';
    if (attempt.status === 'succeeded') return 'Success';
    return { queued: 'Queued', running: 'Running', cancelled: 'Cancelled', unknown: 'Unknown' }[attempt.status];
  }
  type LogState = { chunks: LogRead['chunks']; after: number; next: number | null; available: boolean | null; complete: boolean; truncated: boolean; pending: boolean; attempted: boolean; error: string; result?: LogRead['result']; resultRead?: boolean; resultVersion?: string };
  const logs = new Map<string, LogState>(), openLogs = new Set<string>(), openResults = new Set<string>(), openProofs = new Set<string>(); let panelId = 0;
  function renderLogs(attempt: Attempt, deviceId?: string) {
    const key = attempt.runId + ':' + attempt.id, panel = element('div', undefined, 'step-logs');
    if (attempt.historicalOnly) append(panel, element('small',
      'Imported history' + (attempt.nativeRecordedStatus ? ' · Native recorded status: ' + attempt.nativeRecordedStatus : '') +
      (attempt.closureConfirmed === true ? ' · Completion evidence retained.' : ' · Completion could not be confirmed.'), 'muted'));
    if (attempt.error) append(panel, element('small', attempt.error, 'muted'));
    if (attempt.task) {
      const nativeStatus = attempt.task.nativeStatus ?? attempt.task.status;
      const observing = attempt.status === 'running' && ['succeeded', 'failed', 'cancelled'].includes(nativeStatus);
      append(panel, element('small', 'Agent task · ' + nativeStatus + (observing ? ' · Waiting for workflow completion evidence' : ''), 'muted'));
      const taskDeviceId = attempt.task.deviceId ?? deviceId;
      if (validDeviceId(taskDeviceId) && validDeviceId(attempt.task.employeeId) &&
          typeof attempt.task.sessionId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(attempt.task.sessionId)) {
        const link = element('a', 'Open agent task');
        link.href = remote()?.chatUrl?.(attempt.task.employeeId, attempt.task.sessionId, taskDeviceId) || buildEmployeeChatPath(attempt.task.employeeId, {sessionId: attempt.task.sessionId, deviceId: taskDeviceId});
        link.target = '_blank'; link.rel = 'noopener noreferrer'; append(panel, link);
      }
    }
    if (attempt.logRef === null) {
      if (typeof attempt.resultPreview === 'string') {
        const saved = element('details');
        saved.open = openLogs.has(key);
        saved.ontoggle = () => { if (saved.open) openLogs.add(key); else openLogs.delete(key); };
        append(saved, element('summary', 'View logs'), element('pre', attempt.resultPreview, 'mono'));
        append(panel, saved);
      }
      return panel;
    }
    let state = logs.get(key);
    if (!state) {
      if (logs.size >= 16) { const oldest = logs.keys().next().value!; logs.delete(oldest); openLogs.delete(oldest); openResults.delete(oldest); }
      state = { chunks: [], after: 0, next: null, available: null, complete: false, truncated: false, pending: false, attempted: false, error: '' }; logs.set(key, state);
    }
    const resultVersion = JSON.stringify([attempt.status, attempt.completedAt, attempt.resultPreview]);
    if (state.resultVersion !== resultVersion) { state.resultVersion = resultVersion; state.resultRead = false; }
    const selected = state, toggle = element('button'), content = element('div'), status = element('small', '', 'muted'), output = element('pre', '', 'mono'), more = element('button');
    toggle.type = more.type = 'button'; output.tabIndex = 0; output.setAttribute('aria-label', 'Command output');
    content.id = 'step-logs-' + (++panelId); toggle.setAttribute('aria-controls', content.id); status.setAttribute('role', 'status');
    append(content, status, output, more); append(panel, toggle, content);
    const resultBox = element('div'), resultLabel = element('small', attempt.task ? 'Last agent message' : 'Return message', 'muted');
    const resultPreview = element('pre', '', 'mono'), resultFull = element('pre', '', 'mono'), resultToggle = element('button'), resultStatus = element('small', '', 'muted');
    resultToggle.type = 'button'; resultFull.tabIndex = 0;
    resultFull.id = 'step-result-' + (++panelId); resultToggle.setAttribute('aria-controls', resultFull.id);
    append(resultBox, resultLabel, resultPreview, resultToggle, resultFull, resultStatus); append(panel, resultBox);
    const proofToggle = element('button', 'View workflow proof'), proofBox = element('div', undefined, 'pipeline-proof');
    proofToggle.type = 'button'; proofToggle.hidden = !attempt.task; proofBox.hidden = !openProofs.has(key); proofToggle.setAttribute('aria-expanded', String(!proofBox.hidden)); if (!proofBox.hidden) proofToggle.textContent = 'Hide workflow proof';
    append(panel, proofToggle, proofBox);
    let proofMessage: string | null = null;
    const paintProof = () => {
      if (proofBox.hidden || proofMessage === selected.result?.message) return;
      proofMessage = selected.result?.message ?? null; proofBox.replaceChildren();
      const report = selected.result && readProof(selected.result.message, selected.result.truncated);
      if (!report) { append(proofBox, element('p', selected.pending ? 'Reading saved proof…' : selected.error || 'No complete acceptance report was recorded. Inspect the return message and logs.', 'muted')); proofMessage = null; return; }
      append(proofBox, element('h4', 'Workflow proof'));
      if (report.kind === 'aglit-workflow-result-v1') {
        append(proofBox, element('p', ({ succeeded: 'Succeeded', failed: 'Failed', blocked: 'Blocked' })[report.status]));
      } else {
        append(proofBox, element('p', 'Target: ' + report.target + ' · Installed: ' + report.installedVersion + ' · Expected: ' + report.expectedVersion));
      }
      append(proofBox, element('small', 'Source: ' + report.sourceCommit + ' · Task device: ' + (attempt.task?.deviceId || deviceId || 'Not reported') + ' · Runner: ' + (deviceId || 'Not reported'), 'muted'));
      append(proofBox, element('small', 'Recorded observations from this workflow; case status does not establish release approval.', 'muted'));
      const taskDeviceId = attempt.task?.deviceId ?? deviceId;
      if (validDeviceId(taskDeviceId) && attempt.task?.sessionId && validDeviceId(attempt.task.employeeId) && /^[A-Za-z0-9_-]{1,128}$/.test(attempt.task.sessionId)) {
        const taskLink = element('a', 'Open original proof task');
        taskLink.href = remote()?.chatUrl?.(attempt.task.employeeId, attempt.task.sessionId, taskDeviceId) || buildEmployeeChatPath(attempt.task.employeeId, {sessionId: attempt.task.sessionId, deviceId: taskDeviceId});
        taskLink.target = '_blank'; taskLink.rel = 'noopener noreferrer'; append(proofBox, taskLink);
      }
      let previewQueued = false;
      for (const item of report.cases) {
        const row = element('section', undefined, 'proof-case');
        append(row, element('strong', item.id.replace(/-/g, ' ')), statusBadge(({passed:'Passed',failed:'Failed',blocked:'Blocked','not-verified':'Not verified'})[item.status]));
        for (const reference of item.evidence) {
          const evidence = element('div', undefined, 'proof-evidence'); append(evidence, element('small', reference, 'proof-reference'));
          if (imageReference(reference, attempt.task?.sessionId, attempt.task?.employeeId)) {
            const button = element('button', 'Load screenshot'), feedback = element('small', '', 'muted'); button.type = 'button';
            button.onclick = async () => {
              button.disabled = true; feedback.textContent = 'Reading screenshot…';
              try {
                const blob = await api('proofAsset', undefined, '', {runId: attempt.runId, attemptId: attempt.id, reference});
                if (!active || !evidence.isConnected || !(blob instanceof Blob)) return;
                const url = URL.createObjectURL(blob); proofUrls.add(url);
                const link = element('a'), image = element('img');
                link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer';
                link.setAttribute('aria-label', 'Open original screenshot for ' + item.id);
                image.src = url; image.alt = item.id + ' evidence'; image.loading = 'lazy';
                image.onload = () => { feedback.textContent = 'Open screenshot to inspect original.'; };
                image.onerror = () => { feedback.textContent = 'Screenshot could not be displayed.'; URL.revokeObjectURL(url); proofUrls.delete(url); };
                append(link, image); append(evidence, link); button.remove();
              } catch (error) { feedback.textContent = error instanceof Error ? error.message : 'Screenshot unavailable.'; button.disabled = false; }
            };
            append(evidence, button, feedback);
            // One original screenshot loads with the opened panel; further images remain explicit.
            if (!previewQueued) { previewQueued = true; queueMicrotask(() => { if (button.isConnected) button.click(); }); }
          }
          append(row, evidence);
        }
        if (!item.evidence.length) append(row, element('small', 'No evidence recorded.', 'muted'));
        append(proofBox, row);
      }
    };
    const paint = () => {
      paintProof();
      const open = openLogs.has(key);
      const hasPreview = typeof attempt.resultPreview === 'string', expanded = openResults.has(key);
      const report = selected.result && readProof(selected.result.message, selected.result.truncated);
      const response = report?.kind === 'aglit-workflow-result-v1' ? report.response : selected.result?.message;
      resultBox.hidden = !hasPreview && !selected.result;
      resultPreview.textContent = response?.slice(0, 500) ?? attempt.resultPreview ?? '';
      resultPreview.hidden = expanded && Boolean(selected.result);
      resultFull.hidden = !expanded || !selected.result; resultFull.textContent = response ?? '';
      resultToggle.hidden = !attempt.resultTruncated && !selected.result?.truncated && (response?.length ?? 0) <= 500;
      resultToggle.textContent = expanded ? 'Collapse message' : 'Expand message';
      resultToggle.setAttribute('aria-expanded', String(expanded)); resultToggle.disabled = selected.pending;
      resultStatus.hidden = !expanded;
      resultStatus.textContent = selected.pending ? 'Reading saved message…' : selected.error ||
        (selected.result?.truncated ? 'Showing a bounded saved message.' : selected.resultRead && !selected.result ? 'The full saved message is unavailable.' : '');
      content.hidden = !open; toggle.textContent = open ? 'Hide logs' : 'View logs'; toggle.setAttribute('aria-expanded', String(open));
      status.textContent = selected.error || (selected.pending ? 'Reading logs…' : selected.available === false ? 'Logs are unavailable for this attempt.' : attempt.historicalOnly && selected.available && !selected.complete ? 'Saved logs are incomplete; execution closure is unknown.' : selected.truncated ? 'Showing a bounded log excerpt.' : selected.complete ? 'End of logs.' : selected.available ? 'More output may be available.' : '');
      output.textContent = selected.chunks.map(chunk => chunk.text).join('');
      more.textContent = selected.next !== null ? 'Load more logs' : 'Refresh logs'; more.disabled = selected.pending || selected.complete;
      toggle.disabled = selected.pending;
    };
    const load = async (readResult = false) => {
      if (selected.pending || needsSignIn || !visible() || selected.complete && !readResult) return;
      const after = selected.after; selected.pending = true; selected.attempted = true; selected.error = ''; paint();
      try {
        const value = await api('logs', undefined, '?after=' + after, { runId: attempt.runId, attemptId: attempt.id }) as LogRead;
        if (!value || value.after !== after || !Array.isArray(value.chunks) || value.chunks.length > 256 ||
          typeof value.available !== 'boolean' || typeof value.complete !== 'boolean' || typeof value.truncated !== 'boolean' ||
          value.nextCursor !== null && (!Number.isSafeInteger(value.nextCursor) || value.nextCursor < Math.max(0, after))) throw Error('Log response could not be confirmed.');
        if (value.result !== undefined) {
          if (!value.result || typeof value.result.message !== 'string' || value.result.message.length > 49152 ||
              typeof value.result.truncated !== 'boolean' || Object.keys(value.result).some(key => key !== 'message' && key !== 'truncated')) throw Error('Saved message could not be confirmed.');
          selected.result = value.result;
        }
        selected.resultRead = true;
        if (!value.available) {
          selected.chunks = []; selected.after = 0; selected.next = null;
          selected.available = false; selected.complete = false; selected.truncated = false;
          return;
        }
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
    resultToggle.onclick = () => {
      if (openResults.has(key)) openResults.delete(key); else openResults.add(key);
      paint(); if (openResults.has(key) && !selected.result) void load(true);
    };
    more.onclick = () => { void load(); }; paint();
    proofToggle.onclick = () => { proofBox.hidden = !proofBox.hidden; if (proofBox.hidden) openProofs.delete(key); else openProofs.add(key); proofToggle.textContent = proofBox.hidden ? 'View workflow proof' : 'Hide workflow proof'; proofToggle.setAttribute('aria-expanded', String(!proofBox.hidden)); paintProof(); if (!proofBox.hidden && !selected.resultRead) void load(true); };
    if ((openResults.has(key) || openProofs.has(key)) && !selected.resultRead)
      queueMicrotask(() => { if (panel.isConnected) void load(true); });
    else if (openLogs.has(key) && !selected.attempted)
      queueMicrotask(() => { if (panel.isConnected) void load(); });
    return panel;
  }
  const nativeRequests = new Set<string>();
  async function changeDevicePipeline(view: Queue, name: string, body: unknown, parameters: Record<string,string> = {}) {
    const key = view.definition.id;
    if (nativeRequests.has(key)) return;
    nativeRequests.add(key); render();
    try {
      await api(name, body, '', { pipelineId:key, ...parameters });
      message.textContent = name === 'deviceCancelTask'
        ? 'Cancellation requested. Waiting for the task to close.'
        : name === 'deviceCancelRun' ? 'Run cancellation requested.'
        : name === 'deviceCancelStep' ? 'Step cancellation requested.' : 'Pipeline change saved.';
    } catch (error) { message.textContent = error instanceof Error ? error.message : 'Pipeline change could not be confirmed. Refresh before retrying.'; }
    finally { nativeRequests.delete(key); markReadModelStale(); render(); void refresh(); }
  }
  /** Run-level actions live in the expanded stage cards: New build on the first
   * stage, Cancel run on any stage that is running or queued in the active run. */
  function renderRunActions(view: Queue, step: Step, body: HTMLElement) {
    const management = view.management;
    if (!management) return;
    const disabled = !management.canManage || !fresh(view) || needsSignIn || nativeRequests.has(view.definition.id);
    const activeRunId = management.activeRunId;
    const active = Boolean(activeRunId && view.run?.id === activeRunId && !view.run.historicalOnly);
    if (active && ['pending', 'running'].includes(step.commandState ?? '')) {
      if (view.run!.cancelRequestedAt) append(body, element('small', 'Run cancellation requested. Waiting for started work to close.', 'muted'));
      else if (management.canCancelRun) {
        const cancel = actionButton('Cancel run', async () => {
          if (await confirmDialog('Cancel this run?',
            element('p', 'Queued steps will be skipped. Work that may have started will be tracked until it closes.'), 'Cancel run')) {
            await changeDevicePipeline(view, 'deviceCancelRun', {}, {runId: activeRunId!});
          }
        });
        cancel.disabled = disabled;
        append(body, cancel);
      }
    }
    if (view.definition.steps[0]?.id === step.id && view.run?.status !== 'running') {
      const build = actionButton('New build', () => changeDevicePipeline(view, 'deviceRun', {
        requestId:crypto.randomUUID(), sourceCommit:management.sourceCommit,
        expectedRunId:management.activeRunId || management.lastRunId || null,
      }));
      build.disabled = disabled || Boolean(management.pendingSourceCommit) || Boolean(view.configurationError);
      build.title = 'Run the whole Pipeline again from its current source';
      append(body, build);
    }
  }
  /** The promotion into this stage: automatic (green line) or paused, managed from the card. */
  function renderGate(view: Queue, step: Step, body: HTMLElement) {
    const management = view.management;
    if (!management || view.definition.steps[0]?.id === step.id) return;
    const enabled = management.gates[step.id] !== false;
    if (step.manualApproval === true && !enabled) return;
    const row = element('div', undefined, 'stage-gate-setting');
    append(row, element('span', enabled ? 'Promotes automatically' : 'Promotion paused'));
    const label = enabled ? 'Pause' : 'Promote automatically';
    const toggle = actionButton(label, () => changeDevicePipeline(view, 'deviceGate',
      { enabled:!enabled, expectedRevision:management.revision }, { commandId:step.id }));
    toggle.disabled = !management.canManage || !fresh(view) || needsSignIn || nativeRequests.has(view.definition.id);
    toggle.setAttribute('aria-label', (enabled ? 'Pause promotion to ' : 'Promote automatically to ') + stepName(step));
    append(row, toggle); append(body, row);
  }
  function runnerName(step: Step, attempt?: Attempt) {
    const runner = attempt?.runner;
    return runner?.name || (runner && remote()?.deviceName?.(runner.deviceId)) ||
      (attempt?.task?.employeeId && remote()?.employeeName?.(attempt.task.employeeId)) ||
      (step.employeeId && remote()?.employeeName?.(step.employeeId)) || undefined;
  }
  function renderRunner(step: Step, attempt?: Attempt) {
    const name = runnerName(step, attempt);
    if (!name) return null;
    const label = element('small', 'Employee · ' + name, 'step-employee muted');
    if (step.platform) label.title = 'Required platform: ' + step.platform;
    return label;
  }
  const icons: Record<string, string> = {
    source: '<circle cx="6" cy="18" r="2"/><circle cx="18" cy="6" r="2"/><path d="M6 16V8a2 2 0 0 1 2-2h0M18 8a8 8 0 0 1-8 8H8"/>',
    build: '<path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="m3 8 9 5 9-5M12 13v8"/>',
    staging: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/>',
    workflow: '<rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="13" width="8" height="8" rx="2"/><path d="M7 11v2a2 2 0 0 0 2 2h4"/>',
    production: '<path d="M5 15c-1.5 1.5-2 4-2 6 2 0 4.5-.5 6-2M14 4c3-1 6-1 6-1s0 3-1 6c-1.5 4.5-6 8-9 9l-4-4c1-3 4.5-7.5 8-10z"/><circle cx="15" cy="9" r="1.5"/>',
    step: '<circle cx="12" cy="12" r="8"/>',
  };
  function stageKind(step: Step, workflow: boolean) {
    if (workflow) return 'workflow';
    const words = (step.id + ' ' + stepName(step)).toLowerCase();
    return /build/.test(words) ? 'build' : /production|publish|promote|release|store|review/.test(words) ? 'production'
      : /stag|testflight|internal|deploy/.test(words) ? 'staging' : 'step';
  }
  function withIcon(card: HTMLElement, kind: string) {
    const tile = element('span', undefined, 'stage-icon'); tile.setAttribute('aria-hidden', 'true');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const [name, value] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) svg.setAttribute(name, value);
    svg.innerHTML = icons[kind] ?? icons.step;
    tile.append(svg); card.prepend(tile);
    return card;
  }
  function renderStep(view: Queue, step: Step, name = stepName(step), workflow = false) {
    const attempt = latestAttempt(view, step.id), current = fresh(view);
    const waiting = !attempt && !view.attemptsTruncated && view.run && ['queued', 'running'].includes(view.run.status);
    const awaitingApproval = step.manualApproval === true && !step.promoted && view.management?.gates[step.id] === false &&
      view.run?.id === view.management?.activeRunId && Boolean(view.run) && !view.run?.historicalOnly && !view.run?.cancelRequestedAt && !step.cancellationRequested && step.commandState !== 'skipped' && !attempt;
    const status = !current ? 'Unknown' : step.cancellationRequested
      ? step.commandState === 'skipped' ? 'Cancelled' : 'Cancelling'
      : step.commandState === 'skipped' ? 'Skipped'
      : attempt && ['succeeded', 'blocked', 'cancelled'].includes(attempt.status) ? attemptStatus(attempt)
      : step.commandState === 'succeeded' ? 'Success' : step.commandState === 'failed' ? 'Failed'
      : awaitingApproval ? 'Awaiting approval' : waiting || step.commandState === 'pending' ? 'Queued'
      : attemptStatus(attempt);
    const text = [step.id.includes('/') ? step.id : '', runnerName(step, attempt), attemptDuration(attempt), attempt && attempt.attempt > 1 ? 'Attempt ' + attempt.attempt : '']
      .filter(Boolean).join(' · ');
    const card = withIcon(stageCard(name, status, text, current && attempt?.status === 'running'), stageKind(step, workflow));
    // A step that has not started says what it waits for, in the device's own words.
    if (step.waitReason && ['Queued', 'Awaiting approval'].includes(status) && step.waitReason !== 'Awaiting manual approval')
      append(card, element('small', step.waitReason, 'workflow-detail'));
    if (workflow) card.classList.add('workflow-child');
    if (notifiedTarget?.nodeKey === step.id && notifiedTarget.pipelineId === view.definition.id &&
        view.run && notifiedTarget.runId === view.run.id) {
      markLinkedStage(card, view, step, view.run);
    }
    const body = element('div', undefined, 'stage-body');
    append(body, renderTargetMetadata(view, step.id));
    if (!workflow && view.management) append(body, renderCandidates(view, step));
    if (view.management?.canManage && view.run && !view.run.historicalOnly && !view.run.cancelRequestedAt && !step.cancellationRequested && attempt && !attempt.historicalOnly &&
        attempt.closureConfirmed === true && ['blocked','unknown'].includes(attempt.status)) {
      const retry = actionButton('Retry ' + ('agent' in step ? 'workflow' : 'step'), () => changeDevicePipeline(view, 'deviceRetry',
        { attemptId:attempt.id }, { runId:view.run!.id, commandId:step.id }));
      retry.disabled = !fresh(view) || needsSignIn || nativeRequests.has(view.definition.id);
      append(body, retry);
    }
    if (view.management?.canManage && view.management.canCancelStep && view.run?.id === view.management.activeRunId && view.run &&
        !view.run.historicalOnly && !view.run.cancelRequestedAt && !step.cancellationRequested &&
        ['pending', 'running', 'failed', 'interrupted'].includes(step.commandState ?? '')) {
      const cancel = actionButton('Cancel step', async () => {
        if (await confirmDialog('Cancel this step?',
          element('p', 'Dependent steps will be skipped. Running work is tracked until the runner confirms closure.'), 'Cancel step')) {
          await changeDevicePipeline(view, 'deviceCancelStep', { expectedAttemptId: attempt?.id ?? null },
            { runId: view.run!.id, commandId: step.id });
        }
      });
      cancel.disabled = !current || needsSignIn || nativeRequests.has(view.definition.id);
      cancel.setAttribute('aria-label', 'Cancel step ' + name);
      append(body, cancel);
    }
    if (view.management?.canManage && view.run && !view.run.historicalOnly &&
        view.run.id === view.management.activeRunId &&
        attempt && !attempt.historicalOnly && attempt.closureConfirmed !== true) {
      if (attempt.task?.taskId && attempt.task.deviceId && attempt.task.employeeId) {
        const cancel = actionButton('Cancel task', async () => {
          if (await confirmDialog('Cancel task?', element('p', 'Request cancellation for ' + name + '.'),
            'Cancel task')) {
            await changeDevicePipeline(view, 'deviceCancelTask', { attemptId: attempt.id },
              { runId: attempt.runId, commandId: step.id });
          }
        });
        cancel.disabled = !current || needsSignIn || nativeRequests.has(view.definition.id);
        cancel.setAttribute('aria-label', 'Cancel task for ' + name);
        append(body, cancel);
      }
    }
    if (!workflow) { renderGate(view, step, body); renderRunActions(view, step, body); }
    if (attempt) append(body, renderLogs(attempt, view.runnerId));
    return collapsible(card, body, view.definition.id + '/' + step.id);
  }
  const openStages = new Set<string>(), openCandidates = new Set<string>();
  function deployCandidate(view: Queue, step: Step, sourceCommit: string, options: { bypass?: string; rebuild?: boolean } = {}) {
    return changeDevicePipeline(view, 'deviceDeploy', { stage: step.id, sourceCommit, expectedRevision: view.management!.revision,
      requestId: crypto.randomUUID(), ...(options.bypass ? { bypass: true, reason: options.bypass } : {}), ...(options.rebuild ? { rebuild: true } : {}) });
  }
  /** Each stage lists its candidates (commit id + message) to deploy or redeploy. Manual-approval
   * stages keep their rule: deploying to one is that stage's one-time approval for that commit. */
  function renderCandidates(view: Queue, step: Step) {
    const management = view.management!, list = management.stageCandidates?.[step.id] ?? [], deployed = management.stageDeployed?.[step.id];
    const key = view.definition.id + '/' + step.id, box = element('details', undefined, 'stage-candidates');
    box.open = openCandidates.has(key);
    box.ontoggle = () => { if (box.open) openCandidates.add(key); else openCandidates.delete(key); };
    append(box, element('summary', 'Candidates' + (list.length ? ' (' + list.length + ')' : '')));
    const disabled = !management.canManage || !fresh(view) || needsSignIn || nativeRequests.has(view.definition.id);
    const approval = step.manualApproval === true, name = stepName(step);
    const confirm = async (verb: string, candidate: Candidate, rebuild = false) => {
      const detail = element('p', (approval ? 'This approves ' + name + ' for ' : 'This runs ' + name + ' for ') + short(candidate.sourceCommit) +
        (candidate.subject ? ' (' + candidate.subject + ')' : '') + (rebuild ? ', rebuilding the stages before it first.' : '.'));
      if (await confirmDialog(verb + ' to ' + name + '?', detail, verb)) await deployCandidate(view, step, candidate.sourceCommit, { rebuild });
    };
    for (const candidate of list) {
      const last = candidate.deployments?.[0], current = deployed?.sourceCommit === candidate.sourceCommit;
      const row = element('div', undefined, 'candidate-row'), label = element('div', undefined, 'candidate-label');
      const title = element('div'); append(title, element('code', short(candidate.sourceCommit)), element('span', ' ' + (candidate.subject || 'No commit message')));
      const facts = [current ? 'Deployed here' : '', candidate.origin === 'bypass' ? 'Bypass' + (candidate.reason ? ': ' + candidate.reason : '') : 'Progressed',
        last?.status === 'skipped' ? 'Last attempt skipped' : last ? 'Last deploy ' + last.status : 'Not deployed yet',
        date(candidate.recordedAt)].filter(Boolean).join(' · ');
      append(label, title, element('small', facts, 'muted'));
      const verb = current || candidate.deployments?.length ? 'Redeploy' : 'Deploy';
      const actions = element('div', undefined, 'candidate-actions');
      const deploy = actionButton(verb, () => confirm(verb, candidate));
      deploy.disabled = disabled; deploy.setAttribute('aria-label', verb + ' ' + short(candidate.sourceCommit) + ' to ' + name); append(actions, deploy);
      if (last && ['failed', 'interrupted'].includes(last.status)) {
        const rebuild = actionButton('Rebuild and deploy', () => confirm('Rebuild and deploy', candidate, true));
        rebuild.disabled = disabled; append(actions, rebuild);
      }
      append(row, label, actions); append(box, row);
    }
    if (!list.length) append(box, element('small', 'No candidates yet. A commit becomes a candidate once the stages before it succeed.', 'muted'));
    if (management.canManage) {
      const bypass = actionButton('Deploy another commit…', async () => {
        const detail = element('div'), commit = element('input'), reason = element('textarea');
        commit.placeholder = 'Full commit id (40 characters)'; commit.maxLength = 40; commit.spellcheck = false;
        reason.placeholder = 'Why the workflow is bypassed'; reason.maxLength = 500; reason.rows = 3;
        const field = (text: string, input: HTMLElement) => { const item = element('label', text, 'candidate-field'); append(item, input); return item; };
        append(detail, element('p', 'Bypass the workflow for a commit that has not progressed to ' + name + '. Your account and reason are recorded on the device.' +
          (approval ? ' This also approves the stage for that commit.' : '')), field('Commit', commit), field('Reason', reason));
        if (!await confirmDialog('Bypass the workflow?', detail, 'Deploy')) return;
        const sha = commit.value.trim().toLowerCase(), why = reason.value.trim();
        if (!/^[a-f0-9]{40}$/.test(sha) || !why) { message.textContent = 'Enter the full 40-character commit id and a reason.'; return; }
        await deployCandidate(view, step, sha, { bypass: why });
      });
      bypass.disabled = disabled; append(box, bypass);
    }
    return box;
  }
  /** The card shows name, status and one summary line; its details open on click. */
  function collapsible(card: HTMLElement, body: HTMLElement, key: string) {
    card.classList.add('stage-card'); card.tabIndex = 0;
    const chevron = element('span', undefined, 'stage-chevron'); chevron.setAttribute('aria-hidden', 'true'); append(card, chevron);
    const show = () => { body.hidden = !openStages.has(key); card.setAttribute('aria-expanded', String(!body.hidden)); };
    const toggle = () => { if (openStages.has(key)) openStages.delete(key); else openStages.add(key); show(); };
    card.onclick = event => { if (!body.contains(event.target as Node)) toggle(); };
    card.onkeydown = event => { if (event.target === card && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); toggle(); } };
    append(card, body); show();
    return card;
  }
  const stageBody = (card: HTMLElement) => card.querySelector<HTMLElement>(':scope > .stage-body') ?? card;
  function renderWorkflows(view: Queue, name: string, workflows: Array<{ step: Step; name?: string }>) {
    const ids = workflows.map(workflow => workflow.step.id);
    const dependenciesKnown = workflows.every(workflow => Array.isArray(workflow.step.needs));
    const dependencies = workflows.map(workflow => (workflow.step.needs ?? []).filter(id => ids.includes(id)));
    const dependent = dependencies.some(needs => needs.length > 0);
    const names = new Map(workflows.map(workflow => [workflow.step.id, workflow.name || stepName(workflow.step)]));
    const box = element('div', undefined, 'workflow-children');
    box.setAttribute('aria-label', name + ' workflows');
    for (const [index, workflow] of workflows.entries()) {
      const card = renderStep(view, workflow.step, workflow.name, true);
      if (dependenciesKnown && dependent && dependencies[index].length) append(stageBody(card),
        element('small', 'After ' + dependencies[index].map(id => names.get(id)).join(', '), 'muted'));
      append(box, card);
    }
    return box;
  }
  type Stage = { name: string; command: Step; workflows: Step[] };
  function stageCommands(steps: Step[], persisted?: View['definition']['stages']): Stage[] {
    if (persisted) return persisted.map(stage => ({name:stage.name,command:stage.command,workflows:stage.workflows}));
    const stages: Stage[] = [];
    for (const step of steps) {
      const stage = stages.at(-1);
      if (stage && step.id.startsWith('verify-')) stage.workflows.push(step);
      else stages.push({ name: stepName(step), command: step, workflows: [] });
    }
    return stages;
  }
  function renderQueuedSource(container: HTMLElement, view: Queue, commit: string | undefined) {
    const queued = view.target?.queuedSourceCommit;
    if (queued && queued !== commit) append(container, element('small', 'Queued ' + short(queued), 'muted'));
  }
  function appendProgression(flow: HTMLElement, next: HTMLElement, view?: Queue, step?: Step) {
    const management = view?.management;
    const enabled = !step || step.promoted || management?.gates[step.id] !== false;
    const approval = step?.manualApproval === true && !enabled;
    if (flow.lastElementChild || approval) {
      let connector: HTMLElement;
      if (approval && view && step && management) {
        connector = actionButton('Promote', async () => {
          if (!view.run || view.run.id !== management.activeRunId) return;
          return changeDevicePipeline(view, 'devicePromote', {
            run_id: view.run.id, source_commit: view.run.sourceCommit, environment: step.id,
            expected_revision: management.revision, request_id: crypto.randomUUID(),
          });
        });
        connector.setAttribute('aria-label', 'Promote to ' + stepName(step));
        (connector as HTMLButtonElement).disabled = !management.canManage || !fresh(view) || needsSignIn ||
          nativeRequests.has(view.definition.id) || !view.run || view.run.id !== management.activeRunId ||
          view.run.historicalOnly === true || Boolean(view.run.cancelRequestedAt) ||
          step.cancellationRequested === true || step.commandState === 'skipped';
      } else {
        connector = element('span', enabled ? '' : 'Paused');
        if (enabled) connector.setAttribute('aria-hidden', 'true');
      }
      if (enabled && !approval) { connector.className = 'step-connector' + (step && management ? ' automatic' : ''); append(flow, connector); }
      else {
        // Keep the gate on the connecting line without extra arrow glyphs.
        connector.className = 'gate-pill' + (approval ? ' approval' : ' paused');
        const gate = element('div', undefined, 'step-gate' + (approval ? ' approval' : ' paused'));
        append(gate, connector);
        if (approval && view?.definition.steps.some((item: Step) => item.commandState === 'failed' || item.commandState === 'interrupted')) {
          const warning = element('small', 'A workflow failed or was interrupted. Review its evidence before promoting.', 'muted');
          warning.setAttribute('role', 'status');
          append(gate, warning);
        }
        append(flow, gate);
      }
    }
    append(flow, next);
  }
  function renderLayout(view: Queue, entries: NonNullable<View['definition']['layout']>, scope = ''): HTMLElement {
    const flow = element('section', undefined, 'release-workflow');
    for (const entry of entries) {
      if ('parallel' in entry) {
        const group = element('section', undefined, 'parallel-group');
        group.setAttribute('aria-label', 'Parallel branches');
        const branches = element('div', undefined, 'platform-branches');
        for (const [name, children] of Object.entries(entry.parallel)) {
          const lane = element('section', undefined, 'platform-lane branch-lane');
          lane.setAttribute('aria-label', name);
          const branch = renderLayout(view, children, scope ? scope + '/' + name : name);
          append(lane, element('h2', name, 'platform-name'));
          append(lane, branch);
          append(branches, lane);
        }
        append(group, branches);
        appendProgression(flow, group);
      } else {
        const key = (scope ? scope + '/' : '') + entry.id;
        const command = view.definition.steps.find(step => step.id === key);
        if (!command) { append(flow, element('p', 'Stage configuration is unavailable.', 'muted')); continue; }
        const stage = renderStep(view, command, entry.name ?? entry.id);
        if (entry.workflows?.length) {
          const workflows = entry.workflows.flatMap(item => {
            const step = view.definition.steps.find(step => step.id === (scope ? scope + '/' : '') + item.id);
            return step ? [{ step, name: item.name ?? item.id }] : [];
          });
          appendProgression(flow, stage, view, command);
          if (workflows.length) append(stageBody(stage), renderWorkflows(view, entry.name ?? entry.id, workflows));
          continue;
        }
        appendProgression(flow, stage, view, command);
      }
    }
    return flow;
  }
  function renderSteps(view: Queue) {
    if (view.definition.layout) return renderLayout(view, view.definition.layout);

    const lane = element('section', undefined, 'platform-lane');
    lane.setAttribute('aria-label', view.definition.name + ' pipeline'); append(lane, element('h2', view.definition.name, 'platform-name'));
    append(lane, element('small', 'Source ' + short(view.run?.sourceCommit || view.target?.sourceCommit || view.definition.config?.sourceCommit), 'muted'));
    renderQueuedSource(lane, view, view.run?.sourceCommit || view.target?.sourceCommit || view.definition.config?.sourceCommit);
    append(lane, renderTargetMetadata(view, 'source'));
    if (view.attemptsTruncated) append(lane, element('small', 'Older command attempts are unavailable in this bounded run record.', 'muted'));
    if (reportCurrent(view) && !view.available) append(lane, element('p', 'This pipeline is not configured on the original runner.', 'muted'));
    if (!view.definition.steps.length) {
      append(lane, element('p', 'The runner has not reported command step metadata.', 'muted'));

    }
    const flow = element('div', undefined, 'release-workflow');
    for (const stage of stageCommands(view.definition.steps, view.definition.stages)) {
      const card = renderStep(view, stage.command, stage.name);
      appendProgression(flow, card, view, stage.command);
      if (stage.workflows.length) append(stageBody(card), renderWorkflows(view, stage.name, stage.workflows.map(step => ({ step }))));
    }
    append(lane, flow);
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
        // A superseded run may still have deployed: name the last step that succeeded.
        // The run list carries no step results, so this reads the saved run or the stage's deployed run.
        const label = () => {
          let reached = '';
          const saved = run.status === 'superseded' ? runDetails.get(run.id) : undefined;
          if (saved) { for (const step of saved.steps) if (saved.attempts.some(item => item.stepId === step.id && item.status === 'succeeded')) reached = stepName(step); }
          else if (run.status === 'superseded') for (const step of view.definition.steps) if (view.management?.stageDeployed?.[step.id]?.runId === run.id) reached = stepName(step);
          return short(run.sourceCommit) + ' · ' + (reached ? reached + ' succeeded, ' : '') + run.status + ' · ' + date(run.startedAt || run.createdAt);
        };
        const row = element('details'), summary = element('summary', label()); row.open = openRuns.has(run.id); row.ontoggle = () => { if (row.open) openRuns.add(run.id); else openRuns.delete(run.id); }; append(row, summary);
        if (run.historicalOnly) append(row, element('small',
          'Imported history' + (run.nativeRecordedStatus ? ' · Native recorded status: ' + run.nativeRecordedStatus : '') +
          (run.legacyHistoryComplete === true ? ' · Saved execution evidence retained.' : ' · History is incomplete; outcome is unknown.'), 'muted'));
        const content = element('div'), read = element('button', 'View step attempts'); append(row, content, read); append(rows, row);
        const show = (value: RunDetail) => {
          content.replaceChildren(); summary.textContent = label();
          if (value.attemptsTruncated) append(content, element('p', 'Older command attempts are unavailable in this bounded run record.', 'muted'));
          for (const step of value.steps) {
            const attempt = value.attempts.filter(item => item.stepId === step.id).sort((a, b) => b.attempt - a.attempt)[0];
            const card = stageCard(stepName(step), attemptStatus(attempt), attempt ? 'Attempt ' + attempt.attempt : '');
            const runner = renderRunner(step, attempt);
            if (runner) append(card, runner);
            if (attempt) append(card, renderLogs(attempt, view.runnerId));
            append(content, card);
          }
          read.hidden = true;
        };
        const saved = runDetails.get(run.id); if (saved) show(saved);
        read.onclick = async () => {
          if (needsSignIn || !visible()) return;
          read.disabled = true;
          try { const value = await api('run', undefined, '', { pipelineId: id, runId: run.id }) as RunDetail; if (value.run.id !== run.id || value.run.pipelineId !== id || !Array.isArray(value.attempts) || value.attempts.some(attempt => attempt.runId !== run.id)) throw Error('Saved run could not be confirmed.'); if (runDetails.size >= 32) runDetails.delete(runDetails.keys().next().value!); runDetails.set(run.id, value); if (row.isConnected) show(value); }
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
  const notifiedReads = new Set<string>(), notifiedErrors = new Map<string, string>();
  const openedNotifiedAttempts = new Set<string>();
  function markLinkedStage(card: HTMLElement, view: Queue, step: Step, run: Run) {
    const subject = view.management?.stageCandidates?.[step.id]?.find(candidate => candidate.sourceCommit === run.sourceCommit)?.subject;
    append(card, element('small', 'Commit ' + short(run.sourceCommit) + (subject ? ' · ' + subject : ''), 'workflow-detail linked-stage-source'));
    card.classList.add('linked-pipeline-stage'); card.tabIndex = 0;
    const target = notifiedTarget;
    if (!target || revealedStage === target) return;
    requestAnimationFrame(() => {
      if (!active || notifiedTarget !== target || revealedStage === target || !card.getClientRects().length) return;
      revealedStage = target;
      card.classList.add('linked-pipeline-stage-flash');
      card.focus({ preventScroll: true });
      card.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    });
  }
  function renderLinkedStage(view: Queue, target: PipelineLink & { nodeKey: string }) {
    const panel = element('section', undefined, 'release-workflow');
    panel.setAttribute('aria-label', 'Linked Pipeline step');
    const saved = view.run?.id === target.runId ? { run: view.run, steps: view.definition.steps, attempts: view.attempts }
      : runDetails.get(target.runId);
    if (!saved || saved.run.pipelineId !== target.pipelineId) {
      readLinkedRun(panel, target, 'Pipeline step');
      return panel;
    }
    const step: Step | undefined = saved.steps.find(item => item.id === target.nodeKey);
    if (!step) {
      append(panel, element('p', 'This step is unavailable in the linked run.', 'muted'));
      return panel;
    }
    const attempt = saved.attempts.filter(item => item.stepId === step.id).sort((a, b) => b.attempt - a.attempt)[0];
    const status = attempt ? attemptStatus(attempt) : step.commandState === 'skipped' ? 'Skipped'
      : step.commandState === 'pending' && step.manualApproval && !step.promoted && !saved.run.cancelRequestedAt &&
        view.management?.gates[step.id] === false ? 'Awaiting approval'
      : step.commandState === 'pending' ? 'Pending' : 'Not recorded';
    const card = withIcon(stageCard(stepName(step), status, ''), stageKind(step, false));
    markLinkedStage(card, view, step, saved.run);
    append(panel, card);
    return panel;
  }
  function renderNotifiedAttempt(view: Queue, target: PipelineLink & { attemptId: string }) {
    const key = target.runId + ':' + target.attemptId;
    const panel = element('section', undefined, 'release-workflow');
    panel.setAttribute('aria-label', 'Workflow result');
    append(panel, element('h2', 'Workflow result'));
    const saved = runDetails.get(target.runId);
    if (saved?.run.pipelineId === target.pipelineId) {
      const attempt = saved.attempts.find(item => item.id === target.attemptId && item.runId === target.runId);
      if (!attempt) {
        append(panel, element('p', 'This workflow attempt is unavailable in the saved run.', 'muted'));
        return panel;
      }
      if (!openedNotifiedAttempts.has(key)) {
        openedNotifiedAttempts.add(key); openLogs.add(key); openResults.add(key); openProofs.add(key);
      }
      const step = saved.steps.find(item => item.id === attempt.stepId);
      const card = stageCard(step ? stepName(step) : 'Workflow', attemptStatus(attempt), 'Original workflow attempt');
      append(card, renderLogs(attempt, view.runnerId)); append(panel, card);
      return panel;
    }
    readLinkedRun(panel, target, 'Workflow result');
    return panel;
  }
  function readLinkedRun(panel: HTMLElement, target: PipelineLink, label: string) {
    const key = target.runId + ':' + (target.attemptId ?? target.nodeKey);
    const error = notifiedErrors.get(key);
    append(panel, element('p', error || 'Reading the original ' + label.toLowerCase() + '…', 'muted'));
    if (error) {
      const retry = element('button', 'Retry ' + label.toLowerCase()); retry.type = 'button';
      retry.onclick = () => { notifiedErrors.delete(key); render(); }; append(panel, retry);
    } else if (!notifiedReads.has(key)) {
      notifiedReads.add(key);
      queueMicrotask(async () => {
        try {
          const value = await api('run', undefined, '', { pipelineId: target.pipelineId, runId: target.runId }) as RunDetail;
          if (value.run.id !== target.runId || value.run.pipelineId !== target.pipelineId ||
              !Array.isArray(value.attempts) || value.attempts.some(item => item.runId !== target.runId))
            throw Error('The original ' + label.toLowerCase() + ' could not be confirmed.');
          if (runDetails.size >= 32) runDetails.delete(runDetails.keys().next().value!);
          runDetails.set(target.runId, value);
        } catch (error) {
          notifiedErrors.set(key, error instanceof Error ? error.message : label + ' unavailable.');
        } finally {
          notifiedReads.delete(key);
          if (active && notifiedTarget?.pipelineId === target.pipelineId && notifiedTarget.runId === target.runId &&
              notifiedTarget.attemptId === target.attemptId && notifiedTarget.nodeKey === target.nodeKey) render();
        }
      });
    }
  }
  function pipelineState(selected: PipelinePageRoute) {
    const views = pipelines.filter(view => selected.pipelineId ? view.definition.id === selected.pipelineId : view.definition.packageName === selected.packageName), blockers: string[] = [];
    let setup = !views.length, failed = false;
    if (!readAvailable) blockers.push('Current pipeline status is unavailable.');
    if (!views.length) blockers.push('The original runner has not reported this pipeline configuration.');
    for (const view of views) {
      const name = view.definition.name;
      if (!reportCurrent(view)) { blockers.push(name + ': current run progress is unknown.'); continue; }
      if (view.configurationError) { setup = true; blockers.push(name + ': ' + view.configurationError); continue; }
      if (!view.available) { setup = true; blockers.push(name + ': pipeline configuration is missing on the original runner.'); continue; }
      if (!view.definition.steps.length) { setup = true; blockers.push(name + ': step configuration is unavailable.'); }
      if (view.status === 'blocked' || view.definition.steps.some(step => attemptStatus(latestAttempt(view, step.id)) === 'Blocked')) { failed = true; blockers.push(name + ': a command is blocked.'); }
      if (view.status === 'unknown') blockers.push(name + ': current run progress is unknown.');
      if (!view.run) blockers.push(name + ': native run identity has not been reported.');
    }
    return { views, blockers, label: blockers.length ? failed ? 'Blocked' : setup ? 'Setup needed' : 'Blocked' : 'Progression enabled', style: blockers.length ? 'blocked' : 'good' };
  }
  function cdBadge(selected: PipelinePageRoute) { const state = pipelineState(selected), badge = element('span', state.label, 'status cd-badge ' + state.style); badge.title = state.blockers.join(' ') || 'All configured command progressions are enabled.'; return badge; }
  function pipelinePreview(view: Queue) {
    const preview = element('span', undefined, 'pipeline-preview');
    function row() {
      const line = element('span', undefined, 'preview-line');
      append(preview, line);
      return line;
    }
    function icon(label: string, kind: string, title = label) {
      const node = withIcon(element('span', undefined, 'preview-node'), kind);
      node.title = title;
      append(node, element('small', label));
      return node;
    }
    function layout(entries: NonNullable<View['definition']['layout']>, prefix: string, line: HTMLElement) {
      for (const entry of entries) {
        if ('parallel' in entry) {
          for (const [lane, children] of Object.entries(entry.parallel)) {
            const branch = row();
            append(branch, element('small', lane, 'preview-lane'));
            layout(children, prefix + lane + '/', branch);
          }
          line = row();
          continue;
        }
        const key = prefix + entry.id;
        const step = view.definition.steps.find(item => item.id === key);
        if (step) {
          const title = [key, ...(entry.workflows ?? []).map(child => child.name ?? child.id)].join(' · ');
          append(line, icon(entry.name ?? entry.id, stageKind(step, false), title));
        }
      }
    }
    const line = row();
    if (view.definition.layout) layout(view.definition.layout, '', line);
    else for (const stage of stageCommands(view.definition.steps, view.definition.stages)) {
      const title = [stage.command.id, ...stage.workflows.map(child => stepName(child))].join(' · ');
      append(line, icon(stage.name, stageKind(stage.command, false), title));
    }
    for (const previewRow of Array.from(preview.children)) {
      const firstStage = previewRow.querySelector('.preview-node');
      if (firstStage) previewRow.insertBefore(icon('Source', 'source'), firstStage);
      else previewRow.remove();
    }
    if (!preview.firstElementChild) {
      append(row(), icon('Source', 'source'));
    }
    return preview;
  }
  const openHistoryPages = new Set<string>();
  function render() {
    clearProofUrls();
    const selected = page(); list.hidden = Boolean(selected); detail.hidden = !selected;
    title.textContent = selected?.name || 'Pipelines'; back.hidden = !selected; separator.hidden = !selected;
    description.textContent = selected?.description || ''; description.hidden = !selected?.description;
    badge.hidden = !selected;
    const newPipeline = scope.querySelector<HTMLButtonElement>('#new-pipeline');
    if (newPipeline) newPipeline.hidden = Boolean(selected) || newPipeline.dataset.canRegister !== 'true';
    list.replaceChildren(); detail.replaceChildren();
    if (!selected) {
      const nav = element('nav', undefined, 'pipeline-list'); nav.setAttribute('aria-label', 'Pipelines');
      for (const route of pageRoutes) {
        const link = element('a', undefined, 'list-row');
        link.href = '#';
        link.onclick = event => { event.preventDefault(); selectedPage = pageKey(route); render(); };
        const copy = element('span', undefined, 'pipeline-copy');
        append(copy, element('strong', route.name), element('small', route.description, 'pipeline-description'));
        const arrow = element('span', '→', 'list-arrow');
        arrow.setAttribute('aria-hidden', 'true');
        append(link, copy, cdBadge(route), arrow);
        for (const view of pipelineState(route).views) append(link, pipelinePreview(view));
        append(nav, link);
      }
      append(list, nav);
      if (runnerActivity.length) {
        const activity = element('section', undefined, 'release-workflow');
        activity.setAttribute('aria-label', 'Runner activity');
        append(activity, element('h2', 'Runner activity'));
        for (const row of runnerActivity) {
          const status = {
            preparing: 'Preparing', running: row.executionStarted ? 'Running' : 'Starting', waiting: 'Waiting',
            succeeded: row.closureConfirmed ? 'Success' : 'Closure unconfirmed',
            failed: row.closureConfirmed ? 'Failed' : 'Closure unconfirmed',
            interrupted: row.closureConfirmed ? 'Interrupted' : 'Closure unconfirmed',
          }[row.status];
          const name = row.packagePath && row.packagePath !== '.' ? `${row.packagePath}/${row.nodeKey}` : row.nodeKey;
          append(activity, stageCard(name, status,
            [row.runnerName, row.kind === 'agent' ? 'Workflow' : 'Command', short(row.sourceCommit), date(row.createdAt),
              runnerDuration(row)].filter(Boolean).join(' · '),
            readAvailable && status === 'Running'));
        }
        append(list, activity);
      }
      return;
    }
    const { views, blockers, label, style } = pipelineState(selected);
    const selectedTarget = notifiedTarget;
    const notifiedView = selectedTarget && views.find(view => view.definition.id === selectedTarget.pipelineId);
    if (notifiedView && selectedTarget?.attemptId) append(detail, renderNotifiedAttempt(notifiedView, selectedTarget));
    badge.textContent = label; badge.title = blockers.join(' '); badge.className = 'status cd-badge ' + style;
    if (blockers.length) { const reasons = element('ul', undefined, 'muted'); reasons.setAttribute('aria-label', 'Continuous deployment blockers'); for (const reason of blockers) append(reasons, element('li', reason)); append(detail, reasons); }
    for (const view of views) {
      // One sentence per waiting pipeline: the open run's reason, else why the next run is not admitted.
      const reason = fresh(view) && (view.waitReason || (view.run as (Run & { waitReason?: string }) | null | undefined)?.waitReason);
      if (!reason) continue;
      const waiting = element('p', (views.length > 1 ? view.definition.name + ': ' : '') + reason, 'muted pipeline-wait-reason');
      waiting.setAttribute('role', 'status'); append(detail, waiting);
    }
    {
      const flow = element('section', undefined, 'pipeline-flow ' + (views.length > 1 ? 'platform-flow' : 'release-workflow'));
      const commits = [...new Set(views.map(view => view.run?.sourceCommit || view.target?.sourceCommit || view.definition.config?.sourceCommit).filter(Boolean))];
      const source = stageCard('Source', views.length && views.every(view => fresh(view) && (view.run?.sourceCommit || view.target?.sourceCommit || view.definition.config?.sourceCommit)) ? 'Ready' : 'Unknown', commits.length === 1 ? short(commits[0]) : 'Source identities are reported separately for each pipeline.');
      for (const queued of new Set(views.map(view => view.target?.queuedSourceCommit).filter(commit => commit && !commits.includes(commit)))) {
        append(source, element('small', 'Next source ' + short(queued) + ' · queued', 'workflow-detail'));
      }
      append(flow, withIcon(source, 'source'));
      const branches = element('div', undefined, views.length > 1 ? 'platform-branches' : 'release-workflow');
      for (const view of views) append(branches, renderSteps(view));
      if (views.length > 1) {
        flow.classList.add('source-split');
        branches.style.setProperty('--branch-count', String(views.length));
      }
      appendProgression(flow, branches);
      append(detail, flow);
      if (notifiedView && selectedTarget?.nodeKey &&
          !flow.querySelector('.linked-pipeline-stage')?.getClientRects().length) {
        detail.insertBefore(renderLinkedStage(notifiedView, selectedTarget), flow);
      }
    }
    const history = element('details', undefined, 'pipeline-history'); history.open = openHistoryPages.has(pageKey(selected));
    history.ontoggle = () => { if (history.open) openHistoryPages.add(pageKey(selected)); else openHistoryPages.delete(pageKey(selected)); };
    append(history, element('summary', 'History'));
    for (const view of views) append(history, renderHistory(view));
    append(detail, history);
  }
  function markReadModelStale() {
    readAvailable = false;
  }
  function applyReadModel(value: ReadModel) {
    if (!value || !Array.isArray(value.pipelines)) throw Error('Pipeline response is unavailable.');
    const discovered = remote()?.pageRoutes?.();
    if (discovered) {
      const devices = discovered.filter(route => value.pipelines.some(view => view.definition.id === route.pipelineId));
      pageRoutes.splice(0, pageRoutes.length, ...devices);
    }
    pipelines = value.pipelines.map(view => ({ ...view, key: view.reportKey }));
    runnerActivity = value.runnerActivity ?? [];
    readAvailable = true;
    message.textContent = ''; render();
  }
  // Refresh confirmed writes and device events without requiring a toolbar action.
  async function refresh() {
    if (pending || !active || needsSignIn) return;
    const controller = new AbortController(); reads.add(controller);
    pending = true;
    // The first read waits on every device; never let a slow load look like "no pipelines".
    const loading = !readAvailable && !pipelines.length && !message.textContent;
    if (loading) message.textContent = 'Loading pipelines…';
    try {
      const value = await api('pipelines', undefined, '', {}, {
        signal: controller.signal,
        onProgress: value => applyReadModel(value as ReadModel),
      }) as ReadModel;
      if (!active || controller.signal.aborted) return;
      applyReadModel(value);
    } catch {
      // Keep the last device report. Its timestamp still governs control availability.
      if (loading && message.textContent === 'Loading pipelines…') message.textContent = 'Pipelines are unavailable right now. Refresh to retry.';
      if (active && !controller.signal.aborted) render();
    } finally {
      reads.delete(controller); pending = false;
      lastRefreshFinishedAt = Date.now();
      if (refreshAfterConnection) { refreshAfterConnection = false; void refresh(); }
    }
  }
  function navigate() { render(); }
  listen('popstate', () => {
    const previous = notifiedTarget;
    notifiedTarget = readNotifiedTarget();
    if (notifiedTarget) {
      selectedPage = notifiedTarget.pipelineId;
      if (notifiedTarget.attemptId) openedNotifiedAttempts.delete(notifiedTarget.runId + ':' + notifiedTarget.attemptId);
    } else if (previous) selectedPage = null;
    render();
  });
  listen('aglit:pipeline-access-revoked', () => {
    accessRevision++; stopReads();
    histories.clear(); runDetails.clear(); logs.clear();
    openLogs.clear(); openResults.clear(); openProofs.clear(); openHistory.clear(); openRuns.clear();
    notifiedErrors.clear(); openedNotifiedAttempts.clear();
    pipelines = []; runnerActivity = []; pageRoutes.splice(0, pageRoutes.length);
    readAvailable = false;
    message.textContent = 'Employee access changed. Reconnect to read current pipelines.';
    render();
  });
  listen('aglit:pipeline-connected', () => {
    if (pending) refreshAfterConnection = true; else void refresh();
  });
  listen('aglit:pipelines-changed', () => {
    markReadModelStale(); render();
    if (pending) refreshAfterConnection = true; else void refresh();
  });
  back.onclick = event => { event.preventDefault(); notifiedTarget = null; selectedPage = null; render(); };
  listen('pagehide', () => { active = false; stopReads(); clearProofUrls(); });
  listen('pageshow', event => {
    active = true;
    // pagehide revokes image URLs; a retained document must rebuild proof and
    // re-read its original asset through authorization instead of showing a stale URL.
    if ((event as PageTransitionEvent).persisted) render();
  }); navigate(); void refresh();
  const refreshTimer = window.setInterval(() => {
    if (document.visibilityState !== 'hidden' && Date.now() - lastRefreshFinishedAt >= 15000) void refresh();
  }, 15000);
  listen('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') void refresh();
  });
  return () => { active = false; window.clearInterval(refreshTimer); stopReads(); clearProofUrls(); for (const remove of listeners) remove(); };
}
