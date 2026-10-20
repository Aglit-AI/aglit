import type { components } from '@aglit-ai/types/generated/public-api-types';
import type { managementComponents } from '@aglit-ai/shared-ui/management';
import type { PipelinePageRoute } from './contracts';

/** The current package queue is independent of the retired device controller. */
export function pipelineBrowser(pageRoutes: PipelinePageRoute[], management: typeof managementComponents) {
  type Report = components['schemas']['PipelinePackageCdReport'];
  type Target = components['schemas']['PipelinePackageCdTarget'];
  type Gate = components['schemas']['PipelinePackageCdGateState'];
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
  let timer: ReturnType<typeof setTimeout> | undefined, read: AbortController | undefined;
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
  function stopReads() { clearTimeout(timer); read?.abort(); read = undefined; }
  async function api(name: string, body?: unknown): Promise<unknown> {
    const controller = new AbortController();
    if (!body) read = controller;
    const timeout = setTimeout(() => controller.abort('request-timeout'), 15000);
    const csrf = document.cookie.split(';').map(value => value.trim()).find(value => value.startsWith('aglit_csrf_token='));
    try {
      const response = await fetch(routes[name], {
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
    } finally { clearTimeout(timeout); if (read === controller) read = undefined; }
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
  function renderGate(target: Target, stage: string) {
    const gate = gates.find(value => value.targetId === target.id && value.stage === stage), value = gate?.value;
    const observation = target.gateObservations?.find(item => item.stage === stage);
    const row = element('div', undefined, 'progression'), copy = element('div');
    append(copy, element('strong', (stage === 'default' ? 'Deployment' : stage) + ' progression'));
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
      const status = deploymentStatus(target, stage);
      const card = stageCard(stage === 'default' ? 'Deployment' : stage, status, target.completedStages.includes(stage) && target.completedAt ? 'Completed ' + date(target.completedAt) : '', status === 'Deploying');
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
    badge.textContent = failed ? 'Blocked' : running ? 'In progress' : deployed ? 'Deployed' : 'Unknown';
    badge.className = 'status cd-badge ' + (failed ? 'blocked' : running ? 'running' : deployed ? 'good' : '');
    append(detail, element('p', report ? (fresh() ? 'Reported ' : 'Last reported · current progress unknown · ') + date(report.reportedAt) : 'Current release status is not available yet.', 'muted'));
    if (!targets.length && report) append(detail, element('p', 'No current release queue is reporting this pipeline.', 'muted'));
    for (const target of targets) append(detail, renderTarget(target));
  }
  function schedule() {
    clearTimeout(timer);
    if (visible() && page() && !needsSignIn) timer = setTimeout(() => { void refresh(); }, 15000);
  }
  async function refresh() {
    if (pending || !visible() || !page() || needsSignIn) return;
    pending = true; refreshButton.disabled = true; sync.textContent = 'Updating…';
    try {
      const result = await api('packageCd') as { key: string; report: Report | null; gates: Gate[] };
      if (!visible()) return;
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
