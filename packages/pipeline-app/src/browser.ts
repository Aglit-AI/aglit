import type { components } from '@aglit-ai/types/generated/public-api-types';
import type { managementComponents } from '@aglit-ai/shared-ui/management';
import type { PipelinePageRoute } from './contracts';

/** The current package queue is independent of the retired device controller. */
export function pipelineBrowser(pageRoutes: PipelinePageRoute[], management: typeof managementComponents) {
  type Report = components['schemas']['PipelinePackageCdReport'];
  type Target = components['schemas']['PipelinePackageCdTarget'];
  type Gate = components['schemas']['PipelinePackageCdGateState'];
  type History = components['schemas']['PipelineWorkflowHistory'];
  const { element, append, actionButton } = management();
  const routes = (window as unknown as { pipelineRoutes: Record<string, string> }).pipelineRoutes;
  const list = document.querySelector<HTMLElement>('#pipeline-list')!;
  const detail = document.querySelector<HTMLElement>('#pipeline-detail')!;
  const title = document.querySelector<HTMLElement>('#pipeline-title')!;
  const back = document.querySelector<HTMLAnchorElement>('#pipeline-back')!;
  const badge = document.querySelector<HTMLElement>('#cd-badge')!;
  const message = document.querySelector<HTMLElement>('#message')!;
  const sync = document.querySelector<HTMLElement>('#sync-state')!;
  const refreshButton = document.querySelector<HTMLButtonElement>('#refresh')!;
  const cleanPaths = location.hostname === 'pipelines.aglit.ai';
  let report: Report | null = null, gates: Gate[] = [], reportKey = '', available = false;
  let active = true, pending = false, needsSignIn = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const reads = new Set<AbortController>();
  let savedHistory: History | null = null, historyError = '';
  const requested = new Map<string, { gate: Gate; requestedAt: number }>();
  const visible = () => active && document.visibilityState === 'visible';
  const page = () => pageRoutes.find(route => cleanPaths ? route.path === location.pathname : route.name === location.hash.slice(1));
  const short = (sha?: string) => sha?.slice(0, 12) || 'Not reported';
  const date = (value: string) => new Date(value).toLocaleString();
  const fresh = () => {
    const age = report ? Date.now() - Date.parse(report.reportedAt) : Infinity;
    return available && age >= 0 && age <= Math.max(120000, (report?.intervalSeconds ?? 60) * 3000);
  };
  const gateId = (gate: Pick<Gate, 'targetId' | 'stage'>) => reportKey + ':' + gate.targetId + ':' + gate.stage;
  function observedGate(gate: Gate): Gate {
    const key = gateId(gate), saved = requested.get(key);
    if (!saved?.gate.value) return gate;
    const age = Date.now() - saved.requestedAt;
    if (age < 0 || age >= 120000 || gate.value && gate.value.revision >= saved.gate.value.revision) {
      requested.delete(key); return gate;
    }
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
  async function api(name: string, body?: unknown, query = ''): Promise<unknown> {
    const controller = new AbortController();
    if (!body) reads.add(controller);
    const timeout = setTimeout(() => controller.abort('request-timeout'), 15000);
    const csrf = document.cookie.split(';').map(value => value.trim()).find(value => value.startsWith('aglit_csrf_token='));
    try {
      const response = await fetch(routes[name] + query, {
        method: body ? 'POST' : 'GET', credentials: 'same-origin', signal: controller.signal,
        headers: body ? { 'Content-Type': 'application/json', 'X-AGLIT-CSRF': csrf ? decodeURIComponent(csrf.slice(csrf.indexOf('=') + 1)) : '' } : {},
        body: body ? JSON.stringify(body) : undefined,
      });
      if (response.status === 401 || response.status === 403) {
        needsSignIn = true; throw Error('Reload this page to sign in again.');
      }
      const value = await response.json() as { error?: string };
      if (!response.ok) throw Error(value.error || 'Unable to read the current release queue.');
      return value;
    } catch (error) {
      if (controller.signal.reason === 'request-timeout') throw Error(body ? 'Request timed out. Refresh to check progression before trying again.' : 'Release status timed out. Use Refresh to retry.');
      throw error;
    } finally { clearTimeout(timeout); reads.delete(controller); }
  }
  function stageCard(name: string, status: string, text: string, running = false) {
    const card = element('section', undefined, 'release-stage' + (running ? ' is-running' : ''));
    card.setAttribute('aria-label', name + ': ' + status);
    append(card, element('h3', name), element('strong', status, running ? 'stage-activity' : 'stage-status'));
    if (text) append(card, element('small', text));
    return card;
  }
  function deploymentStatus(target: Target, stage: string) {
    if (!fresh()) return 'Unknown';
    if (target.completedStages.includes(stage) || target.phase === 'idle' && target.deployedCommit === target.sourceCommit && target.deployedCommit) return 'Deployed';
    if (target.phase === 'deploying' && target.stage === stage) return 'Deploying';
    if (target.phase === 'attention' && target.stage === stage) return 'Needs attention';
    if (target.phase === 'build-failed') return 'Blocked by build';
    const gate = gates.find(value => value.targetId === target.id && value.stage === stage);
    if (gate?.available && gate.value?.enabled === false || target.phase === 'paused' && target.stage === stage) return 'Paused';
    if (target.phase === 'waiting' && target.stage === stage) return 'Waiting for progression setting';
    return target.phase === 'building' ? 'Waiting for build' : 'Waiting';
  }
  function stageLabel(stage: string) {
    return page()?.nativeRelease?.stages.find(value => value.id === stage)?.label || (stage === 'default' ? 'Deployment' : stage);
  }
  function stageStatus(target: Target, stage: string) {
    const status = deploymentStatus(target, stage);
    if (stage !== 'verify-canary' && stage !== 'verify-production') return status;
    return status === 'Deployed' ? 'Passed' : status === 'Deploying' ? 'Checking' : status === 'Needs attention' ? 'Failed' : status;
  }
  function renderNativePlan(selected: PipelinePageRoute, reported: boolean) {
    const plan = selected.nativeRelease!;
    const known = fresh();
    append(detail, element('h2', 'Release targets and required workflows'));
    append(detail, element('p', reported
      ? 'Reported runs appear below. Their report does not identify an operating system; Mac and Windows coverage remains unconfirmed.'
      : known ? 'Not configured · awaiting native activation. These required targets and checks have no reporting native queue yet.'
      : 'Configuration unknown · awaiting a current queue report. Required targets and checks remain visible below.', 'muted'));
    for (const [index, name] of ['Canary GitHub release', 'Production GitHub release'].entries()) {
      const article = element('article', undefined, 'release-target');
      append(article, element('h3', name), element('strong', reported ? 'Platform coverage unknown' : known ? 'Not configured' : 'Unknown'));
      const links = element('p');
      const url = index === 0 ? plan.canaryUrl : plan.productionUrl, link = element('a', url); link.href = url; append(links, link);
      append(article, links, element('small', 'Build platforms: ' + plan.platforms.join(' + ') + ' · Both platforms required.'));
      const workflow = element('div', undefined, 'release-workflow');
      for (const [position, stage] of plan.stages.slice(index * 2, index * 2 + 2).entries()) {
        if (position) append(workflow, element('span', '→', 'stage-arrow'));
        append(workflow, stageCard(stage.label, 'Required', ''));
      }
      append(article, workflow); append(detail, article);
    }
  }
  function renderSavedWorkflows(selected: PipelinePageRoute) {
    const section = element('section', undefined, 'saved-workflows');
    append(section, element('h2', 'Saved workflows and settings'), element('p', 'Preserved cloud archive. Later records written only to the retired device service may be absent. Historical records do not start work or determine the current queue badge. Devices below are saved verification context; release destinations are the GitHub repositories above.', 'muted'));
    if (!savedHistory || savedHistory.packageName !== selected.releasePackageName?.split('/').pop()) {
      append(section, element('p', historyError || 'Loading saved workflows…', 'muted')); append(detail, section); return;
    }
    append(section, element('small', 'Cloud archive read ' + date(savedHistory.readAt)));
    if (historyError) append(section, element('p', historyError + ' · Showing the last read records.', 'muted'));
    for (const channel of ['canary', 'production'] as const) {
      const card = element('article', undefined, 'release-target'), label = channel === 'canary' ? 'Staging' : 'Production';
      const policy = savedHistory.policies.find(value => value.channel === channel && value.flowId === 'desktop');
      append(card, element('h3', label), element('strong', policy ? 'Saved progression: ' + (policy.deployEnabled ? 'Enabled' : 'Disabled') : 'No saved progression setting'));
      if (policy) append(card, element('p', 'Revision ' + policy.revision + ' · Automatic release ' + (policy.autoDeployEnabled ? 'enabled' : 'disabled') + ' · Rollbacks ' + (policy.rollbackEnabled ? 'enabled' : 'disabled') + ' · Automatic rollback ' + (policy.autoRollbackEnabled ? 'enabled' : 'disabled')));
      append(card, element('h4', 'Saved device context'));
      for (const resource of savedHistory.resources.filter(value => value.stage === channel)) {
        append(card, element('p', resource.name + ' · ' + resource.provider));
        if (resource.url) { const link = element('a', resource.url); link.href = resource.url; append(card, link); }
      }
      for (const team of savedHistory.teams.filter(value => value.channel === channel)) append(card, element('p', team.name + ' · ' + team.devices.map(device => device.name + ' (' + device.platform + ')').join(', ')));
      for (const definition of savedHistory.definitions) {
        const row = element('details'); append(row, element('summary', definition.name));
        const matching = savedHistory.jobs.filter(job => (job.channel === channel || job.action === (channel === 'canary' ? 'canary' : 'promote')) && (job.action === definition.id || job.outcomes.some(outcome => outcome.workflow === definition.id)));
        if (!matching.length) append(row, element('p', definition.id === 'gates' ? (policy?.steps.length || 0) + ' saved steps' : 'No recorded outcome in the latest 100 saved jobs.', 'muted'));
        for (const job of matching.slice(0, 3)) {
          append(row, element('p', 'Historical · ' + job.action + ' · ' + job.state + ' · ' + short(job.sourceCommit) + ' · ' + new Date(job.updatedAt).toLocaleString()));
          for (const outcome of job.outcomes.filter(value => value.workflow === definition.id)) append(row, element('small', outcome.deviceId + ' · ' + outcome.name + ' · ' + outcome.state));
        }
        append(card, row);
      }
      for (const step of policy?.steps || []) append(card, element('p', step.label + ' · ' + (step.type === 'not-before' ? 'Release window ' + new Date(step.notBefore).toLocaleString() : 'Manual QA') + ' · ' + (policy?.approvals.filter(value => value.stepId === step.id).length || 0) + ' saved approvals'));
      append(section, card);
    }
    const history = element('details'); append(history, element('summary', 'Historical executions · latest ' + savedHistory.jobs.length));
    for (const job of savedHistory.jobs) {
      const row = element('details'); append(row, element('summary', job.action + ' · ' + job.state + ' · ' + new Date(job.createdAt).toLocaleString()), element('p', 'Source ' + short(job.sourceCommit) + ' · Job ' + job.id, 'mono'));
      if (job.workflowForDeploy || job.postDeployForJobId) append(row, element('small', 'Deployment ' + (job.workflowForDeploy || job.postDeployForJobId)));
      for (const outcome of job.outcomes) append(row, element('small', outcome.deviceId + ' · ' + outcome.name + ' · ' + outcome.state));
      append(history, row);
    }
    append(section, history); append(detail, section);
  }
  function renderGate(target: Target, stage: string) {
    const gate = gates.find(value => value.targetId === target.id && value.stage === stage), value = gate?.value;
    const observation = target.gateObservations?.find(item => item.stage === stage);
    const row = element('div', undefined, 'progression'), copy = element('div');
    append(copy, element('strong', stageLabel(stage) + ' progression'));
    const requestedLabel = gate?.available && value ? value.enabled ? 'Enabled' : 'Paused' : 'Unknown';
    const observedLabel = observation?.enabled === undefined ? 'Not observed' : observation.enabled ? 'Enabled' : 'Paused';
    append(copy, element('small', 'Requested: ' + requestedLabel + ' · Runner: ' + observedLabel + (observation ? ' · ' + date(observation.observedAt) : '')));
    if (value && observation?.revision !== undefined && value.revision > observation.revision) append(copy, element('small', 'Waiting for the runner to observe this change.'));
    const toggle = actionButton(value?.enabled === false ? 'Enable progression' : 'Disable progression', async () => {
      if (!gate?.available || !value) throw Error('Refresh the progression setting before editing.');
      const saved = await api('packageCdGate', { key: reportKey, targetId: target.id, stage, expectedRevision: value.revision, enabled: !value.enabled }) as Gate;
      requested.set(gateId(saved), { gate: saved, requestedAt: Date.now() });
      gates = gates.map(item => item.targetId === saved.targetId && item.stage === saved.stage ? saved : item);
      render(); await refresh();
    }, { before: () => { message.textContent = ''; }, onError: error => { message.textContent = error instanceof Error ? error.message : 'Unable to update progression.'; } });
    toggle.disabled = !available || !gate?.available || !value || needsSignIn;
    append(row, copy, toggle); return row;
  }
  function renderTarget(target: Target) {
    const article = element('article', undefined, 'release-target'), header = element('div', undefined, 'release-heading');
    append(header, element('h2', target.id), element('small', 'Last deployed · ' + short(target.deployedCommit), 'mono')); append(article, header);
    const workflow = element('div', undefined, 'release-workflow');
    const current = fresh(), building = current && target.phase === 'building';
    const built = ['ready', 'deploying', 'paused', 'waiting', 'attention'].includes(target.phase) || target.phase === 'idle' && Boolean(target.deployedCommit);
    append(workflow, stageCard('Source', current ? target.sourceCommit ? 'Ready' : 'Not reported' : 'Unknown', short(target.sourceCommit)), element('span', '→', 'stage-arrow'));
    append(workflow, stageCard('Build', !current ? 'Unknown' : building ? 'Building' : target.phase === 'build-failed' ? 'Failed' : built ? 'Built' : 'Waiting', target.startedAt ? 'Started ' + date(target.startedAt) : '', building));
    for (const stage of target.stages || []) {
      const status = stageStatus(target, stage);
      const card = stageCard(stageLabel(stage), status, target.completedStages.includes(stage) && target.completedAt ? 'Completed ' + date(target.completedAt) : '', status === 'Deploying' || status === 'Checking');
      const gate = gates.find(value => value.targetId === target.id && value.stage === stage);
      const enabled = current && gate?.available ? gate.value?.enabled : undefined;
      const cd = element('span', enabled === true ? 'Continuous Deployment' : enabled === false ? 'Continuous Deployment paused' : 'Continuous Deployment unknown', 'cd-badge stage-cd ' + (enabled === true ? 'good' : enabled === false ? 'blocked' : ''));
      cd.title = enabled === true ? 'Automatic deployment progression is enabled for this stage.' : enabled === false ? 'Automatic deployment progression is paused for this stage.' : 'Refresh to read the current deployment progression setting.';
      append(card, cd);
      append(workflow, element('span', '→', 'stage-arrow'), card);
    }
    append(article, workflow);
    for (const stage of target.stages || []) append(article, renderGate(target, stage));
    if (target.stages?.length) append(article, element('p', 'Progression changes apply before the next deployment. A deployment already running will finish.', 'muted'));
    return article;
  }
  function render() {
    const selected = page(); list.hidden = Boolean(selected); detail.hidden = !selected;
    title.textContent = selected?.name || 'Pipelines'; back.hidden = !selected; refreshButton.hidden = !selected; badge.hidden = !selected;
    list.replaceChildren(); detail.replaceChildren();
    if (!selected) {
      sync.textContent = ''; message.textContent = '';
      const nav = element('nav', undefined, 'pipeline-list'); nav.setAttribute('aria-label', 'Pipelines');
      for (const route of pageRoutes) {
        const link = element('a', undefined, 'list-row'); link.href = 'https://pipelines.aglit.ai' + route.path;
        const copy = element('span', undefined, 'pipeline-copy'); append(copy, element('strong', route.name), element('small', route.description, 'pipeline-description'));
        const arrow = element('span', '→', 'list-arrow'); arrow.setAttribute('aria-hidden', 'true'); append(link, copy, arrow); append(nav, link);
      }
      append(list, nav); return;
    }
    const targets = report?.targets.filter(target => target.packageName === selected.releasePackageName) || [];
    const disabled = available && gates.some(gate => targets.some(target => target.id === gate.targetId) && gate.available && gate.value?.enabled === false);
    const failed = disabled || fresh() && targets.some(target => ['build-failed', 'attention'].includes(target.phase));
    const running = fresh() && targets.some(target => ['building', 'deploying', 'ready'].includes(target.phase));
    const deployed = fresh() && targets.length > 0 && targets.every(target => target.phase === 'idle' && target.deployedCommit);
    badge.textContent = failed ? 'Blocked' : running ? 'In progress' : selected.nativeRelease ? targets.length ? 'Coverage unknown' : fresh() ? 'Not configured' : 'Unknown' : deployed ? 'Deployed' : 'Unknown';
    badge.className = 'status cd-badge ' + (failed ? 'blocked' : running ? 'running' : deployed && !selected.nativeRelease ? 'good' : '');
    append(detail, element('p', report ? (fresh() ? 'Reported ' : 'Last reported · current progress unknown · ') + date(report.reportedAt) : 'Current release status is not available yet.', 'muted'));
    if (selected.nativeRelease) renderNativePlan(selected, targets.length > 0);
    else if (!targets.length && report) append(detail, element('p', 'No current release queue is reporting this pipeline.', 'muted'));
    for (const target of targets) append(detail, renderTarget(target));
    if (selected.nativeRelease) renderSavedWorkflows(selected);
  }
  function schedule() {
    clearTimeout(timer);
    if (visible() && page() && !needsSignIn) timer = setTimeout(() => { void refresh(); }, 15000);
  }
  async function refresh() {
    if (pending || !visible() || !page() || needsSignIn) return;
    pending = true; refreshButton.disabled = true; sync.textContent = 'Updating…';
    try {
      const selected = page();
      const results = await Promise.allSettled([api('packageCd'), selected?.nativeRelease
        ? api('workflowHistory', undefined, '?package=' + encodeURIComponent(selected.releasePackageName!.split('/').pop()!)) : Promise.resolve(null)]);
      if (!visible()) return;
      if (results[1].status === 'fulfilled') { savedHistory = results[1].value as History | null; historyError = ''; }
      else historyError = 'Saved workflows unavailable. Refresh to retry.';
      if (results[0].status === 'rejected') throw results[0].reason;
      const result = results[0].value as { key: string; report: Report | null; gates: Gate[] };
      reportKey = result.key; report = result.report; gates = result.gates.map(observedGate); available = true;
      message.textContent = ''; sync.textContent = 'Updated ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); render();
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError' || !visible()) return;
      available = false; render(); sync.textContent = 'Refresh to retry';
      message.textContent = error instanceof Error ? error.message : 'Unable to refresh release status.';
    } finally { pending = false; refreshButton.disabled = false; schedule(); }
  }
  function navigate() { stopReads(); canonicalize(); render(); void refresh(); }
  refreshButton.onclick = () => { void refresh(); };
  window.addEventListener('hashchange', navigate); window.addEventListener('popstate', navigate);
  document.addEventListener('visibilitychange', () => { if (visible()) void refresh(); else stopReads(); });
  window.addEventListener('pagehide', () => { active = false; stopReads(); });
  window.addEventListener('pageshow', () => { active = true; void refresh(); });
  navigate();
}
