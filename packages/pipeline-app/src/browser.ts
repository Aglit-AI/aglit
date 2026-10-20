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
  function statusBadge(status: string, running = false) {
    const state = ['Ready', 'Built', 'Deployed', 'Passed', 'published', 'approved'].includes(status) ? 'good' : ['Failed', 'Needs attention', 'Blocked by build', 'rejected'].includes(status) ? 'failed' : status === 'Paused' ? 'blocked' : running ? 'running' : '';
    return element('span', status, 'status ' + state + (running ? ' stage-activity' : ''));
  }
  function stageCard(name: string, status: string, text: string, running = false) {
    const card = element('section', undefined, 'workflow-row release-stage' + (running ? ' is-running' : ''));
    card.setAttribute('aria-label', name + ': ' + status);
    append(card, element('h3', name), statusBadge(status, running));
    if (text) append(card, element('small', text, 'workflow-detail'));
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
    return stage === 'build' ? 'Build' : page()?.nativeRelease?.stages.find(value => value.id === stage)?.label || page()?.releaseResources?.find(resource => resource.deployStage === stage)?.name || (stage === 'default' ? 'Deployment' : stage === 'verify-canary' ? 'Staging workflows' : stage === 'verify-production' ? 'Production workflows' : stage);
  }
  function stageStatus(target: Target, stage: string) {
    const status = deploymentStatus(target, stage);
    if (!stage.startsWith('verify-')) return status;
    return status === 'Deployed' ? 'Passed' : status === 'Deploying' ? 'Checking' : status === 'Needs attention' ? 'Failed' : status;
  }
  function renderWorkflowBox(selected: PipelinePageRoute, channel: 'canary' | 'production' | undefined, target?: Target) {
    const box = element('section', undefined, 'workflows ' + channel), heading = element('div', undefined, 'workflow-heading');
    box.setAttribute('aria-label', channel ? (channel === 'canary' ? 'Staging' : 'Production') + ' workflows' : 'Reported workflows');
    append(heading, element('h3', 'Workflows')); if (channel) append(heading, renderArrow(target, channel === 'canary' ? 'verify-canary' : 'verify-production')); append(box, heading);
    const verify = channel === 'canary' ? 'verify-canary' : 'verify-production';
    const check = channel ? selected.nativeRelease?.stages.find(stage => stage.id === verify) || (target?.stages?.includes(verify) ? {id:verify,label:stageLabel(verify)} : undefined) : undefined;
    if (check) append(box, stageCard(check.label, target?.stages?.includes(check.id) ? stageStatus(target, check.id) : 'Required', '', Boolean(target && target.stage === check.id && target.phase === 'deploying' && fresh())));
    const history = channel && savedHistory?.packageName === selected.name ? savedHistory : null;
    const policy = history?.policies.find(value => value.channel === channel && value.flowId === (selected.name === 'mobile-app' ? 'mobile' : 'desktop'));
    for (const definition of selected.workflowDefinitions || []) {
      const matching = history?.jobs.filter(job => (job.channel === channel || job.action === (channel === 'canary' ? 'canary' : 'promote')) && (job.action === definition.id || job.outcomes.some(outcome => outcome.workflow === definition.id))) || [];
      const row = element('div', undefined, 'workflow-row'), panel = element('details', undefined, 'workflow-panel'), summary = element('summary', definition.name);
      const failed = matching[0]?.state === 'failed' || matching[0]?.outcomes.some(value => value.workflow === definition.id && value.state === 'failed');
      const state = definition.id === 'gates' && policy ? 'Saved' : matching.length ? 'Historical · ' + (failed ? 'Failed' : matching[0].state) : history ? 'Not recorded' : 'Unknown';
      append(summary, element('span', state, 'status ' + (failed ? 'failed' : ''))); append(panel, summary);
      if (definition.id === 'gates' && policy) {
        append(panel, element('p', 'Saved progression: ' + (policy.deployEnabled ? 'Enabled' : 'Disabled') + ' · Revision ' + policy.revision));
        for (const step of policy.steps) append(panel, element('p', step.label + ' · ' + (step.type === 'not-before' ? new Date(step.notBefore).toLocaleString() : 'Manual QA') + ' · ' + policy.approvals.filter(value => value.stepId === step.id).length + ' saved approvals'));
      }
      for (const job of matching.slice(0, 3)) {
        append(panel, element('p', 'Historical · ' + job.action + ' · ' + job.state + ' · ' + short(job.sourceCommit) + ' · ' + new Date(job.updatedAt).toLocaleString()));
        for (const outcome of job.outcomes.filter(value => value.workflow === definition.id)) append(panel, element('small', outcome.deviceId + ' · ' + outcome.name + ' · ' + outcome.state));
      }
      append(row, panel); append(box, row);
    }
    if (!history && (selected.nativeRelease || selected.name === 'mobile-app')) append(box, element('small', historyError || 'Saved state not available yet.', 'muted'));
    return box;
  }
  function renderReleaseFlow(selected: PipelinePageRoute, targets: Target[]) {
    const stages = element('section', undefined, 'stages'), source = element('section', undefined, 'source');
    const mobile = selected.name === 'mobile-app', target = targets[0], shown = new Set<string>();
    const shownKey = (owner: Target, stage: string) => owner.id + ':' + stage;
    for (const owner of targets.length ? targets : [undefined]) {
      if (targets.length > 1 && owner) append(source, element('small', owner.id));
      append(source, renderSourceBuild(owner));
    }
    append(stages, source);
    for (const channel of ['canary', 'production'] as const) {
      const publish = channel === 'canary' ? 'canary' : 'default';
      if (!mobile) { append(stages, renderArrow(target, publish)); if (target) shown.add(shownKey(target, publish)); }
      const stage = element('section', undefined, 'stage ' + channel), heading = element('div', undefined, 'stage-heading'), cards = element('div', undefined, 'resources');
      stage.setAttribute('aria-label', (channel === 'canary' ? 'Staging' : 'Production') + ' deployment targets');
      const resources = selected.releaseResources?.filter(value => value.stage === channel) || [];
      const reportedMobile = mobile && targets.some(owner => resources.some(resource => resource.deployStage && owner.stages?.includes(resource.deployStage)));
      const known = !mobile && Boolean(target?.stages?.includes(publish));
      const title = selected.nativeRelease ? channel === 'canary' ? 'Canary GitHub release' : 'Production GitHub release' : channel === 'canary' ? 'Staging' : 'Production';
      append(heading, element('h3', title), statusBadge(known ? stageStatus(target!, publish) : reportedMobile ? 'Reported' : fresh() ? 'Not configured' : 'Unknown'));
      append(stage, heading, cards);
      if (selected.nativeRelease) {
        const url = channel === 'canary' ? selected.nativeRelease.canaryUrl : selected.nativeRelease.productionUrl, link = element('a', url.replace('https://github.com/', '')); link.href = url;
        const resource = element('article', undefined, 'resource'); append(resource, link, element('p', selected.nativeRelease.platforms.join(' + ') + ' required')); append(cards, resource);
      }
      for (const resource of resources) {
        const owners = mobile && resource.deployStage ? targets.filter(value => value.stages?.includes(resource.deployStage!)) : [];
        const owner = owners.length === 1 ? owners[0] : undefined;
        if (owner && resource.deployStage) shown.add(shownKey(owner, resource.deployStage));
        const card = element('article', undefined, 'resource'), top = element('div', undefined, 'resource-top');
        const store = savedHistory?.packageName === 'mobile-app' ? savedHistory.mobileStores?.find(value => value.store === resource.id) : undefined;
        const age = store ? Date.now() - store.checkedAt : Infinity, currentStore = age >= 0 && age <= 180000;
        const status = owner && resource.deployStage ? stageStatus(owner, resource.deployStage) : store && currentStore ? store.state.replace(/-/g, ' ') : resource.integration === 'local' ? 'Local' : selected.name !== 'mobile-app' && known ? stageStatus(target!, publish) : 'Unknown';
        append(top, element('h3', resource.name)); if (mobile) append(top, renderArrow(owner, resource.deployStage || 'production')); append(top, statusBadge(status)); append(card, top, element('small', (selected.name === 'mobile-app' ? ['testflight', 'app-store'].includes(resource.id) ? 'iOS · ' : 'Android · ' : '') + resource.provider));
        if (store) append(card, element('p', 'Last observed ' + new Date(store.checkedAt).toLocaleString() + ' · ' + store.state.replace(/-/g, ' ') + ' · ' + (store.version || 'Unknown version') + ' (' + (store.build || 'Unknown build') + ')'));
        const url = resource.url || store?.consoleUrl;
        if (url) { const link = element('a', url.replace('https://', '')); link.href = url; append(card, link); }
        append(cards, card);
      }
      append(stages, stage, renderWorkflowBox(selected, channel, mobile ? undefined : target));
      if (target && !mobile) shown.add(shownKey(target, channel === 'canary' ? 'verify-canary' : 'verify-production'));
    }
    for (const owner of targets) for (const stage of owner.stages || []) {
      if (shown.has(shownKey(owner, stage))) continue;
      const workflows = renderWorkflowBox(selected, undefined);
      if (stage.startsWith('verify-')) append(workflows, renderArrow(owner, stage), stageCard(stageLabel(stage), stageStatus(owner, stage), owner.id));
      else {
        const box = element('section', undefined, 'stage reported-stage'); box.setAttribute('aria-label', stageLabel(stage) + ' deployment target');
        append(box, renderArrow(owner, stage), stageCard(stageLabel(stage), stageStatus(owner, stage), owner.id)); append(stages, box);
      }
      append(stages, workflows);
    }
    append(detail, stages);
  }
  function renderSavedHistory(selected: PipelinePageRoute) {
    const history = savedHistory?.packageName === selected.name ? savedHistory : null;
    if (!history) return;
    const archive = element('details', undefined, 'saved-workflows'); append(archive, element('summary', 'Saved records · cloud archive'), element('p', 'Later device-only records may be absent. Read ' + date(history.readAt), 'muted'));
    for (const team of history.teams) append(archive, element('p', team.name + ' · ' + team.devices.map(device => device.name + ' (' + device.platform + ')').join(', ')));
    for (const job of history.jobs) append(archive, element('p', job.action + ' · ' + job.state + ' · ' + new Date(job.updatedAt).toLocaleString() + ' · ' + short(job.sourceCommit), 'mono'));
    append(detail, archive);
  }
  function renderArrow(target: Target | undefined, stage: string) {
    const gate = target && gates.find(value => value.targetId === target.id && value.stage === stage), value = gate?.value;
    const known = available && gate?.available && value;
    const label = known ? value.enabled ? 'Enabled' : 'Disabled' : 'Unavailable';
    const action = (value?.enabled === false ? 'Enable' : 'Disable') + ' progression into ' + stageLabel(stage);
    const toggle = actionButton('↓ ' + label, async () => {
      if (!target || !gate?.available || !value) throw Error('Refresh the progression setting before editing.');
      const saved = await api('packageCdGate', { key: reportKey, targetId: target.id, stage, expectedRevision: value.revision, enabled: !value.enabled }) as Gate;
      requested.set(gateId(saved), { gate: saved, requestedAt: Date.now() });
      gates = gates.map(item => item.targetId === saved.targetId && item.stage === saved.stage ? saved : item);
      render(); await refresh();
    }, { before: () => { message.textContent = ''; }, onError: error => { message.textContent = error instanceof Error ? error.message : 'Unable to update progression.'; } });
    toggle.className = 'stage-arrow ' + (known ? value.enabled ? 'enabled' : 'disabled' : 'unavailable');
    toggle.disabled = !known || needsSignIn;
    toggle.setAttribute('aria-label', known ? action : stageLabel(stage) + ' progression unavailable');
    if (known) toggle.setAttribute('aria-pressed', String(value.enabled));
    toggle.title = known ? action + '. A command already running will finish.' : 'No current progression setting is available.';
    return toggle;
  }
  function renderSourceBuild(target?: Target) {
    const workflow = element('div', undefined, 'release-workflow'), current = fresh(), building = current && target?.phase === 'building';
    const beforeBuild = target?.stage === 'build' && ['paused', 'waiting'].includes(target.phase);
    const built = target && !beforeBuild && (['ready', 'deploying', 'paused', 'waiting', 'attention'].includes(target.phase) || target.phase === 'idle' && Boolean(target.deployedCommit));
    append(workflow, stageCard('Source', current && target?.sourceCommit ? 'Ready' : 'Unknown', short(target?.sourceCommit)), renderArrow(target, 'build'));
    append(workflow, stageCard('Build', !current ? 'Unknown' : !target ? 'Not configured' : building ? 'Building' : beforeBuild ? target.phase === 'paused' ? 'Paused' : 'Waiting for progression setting' : target.phase === 'build-failed' ? 'Failed' : built ? 'Built' : 'Waiting', target?.startedAt ? 'Started ' + date(target.startedAt) : '', building));
    return workflow;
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
    badge.textContent = failed ? 'Blocked' : running ? 'In progress' : selected.nativeRelease ? targets.length ? 'Coverage unknown' : fresh() ? 'Not configured' : 'Unknown' : deployed && selected.name !== 'mobile-app' ? 'Deployed' : 'Unknown';
    badge.className = 'status cd-badge ' + (failed ? 'blocked' : running ? 'running' : deployed && !selected.nativeRelease && selected.name !== 'mobile-app' ? 'good' : '');
    append(detail, element('p', report ? (fresh() ? 'Reported ' : 'Last reported · current progress unknown · ') + date(report.reportedAt) : 'Current release status is not available yet.', 'muted'));
    renderReleaseFlow(selected, targets);
    renderSavedHistory(selected);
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
      const results = await Promise.allSettled([api('packageCd'), (selected?.nativeRelease || selected?.name === 'mobile-app')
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
