import type { components } from '@aglit-ai/types/generated/public-api-types';
import type { managementComponents } from '@aglit-ai/shared-ui/management';
import type { PackageCdReportSource } from './package-cd-report.cjs';
import type { PipelinePageRoute } from './contracts';

/** The current package queue is independent of the retired device controller. */
export function pipelineBrowser(pageRoutes: PipelinePageRoute[], management: typeof managementComponents, sources: readonly PackageCdReportSource[]) {
  type Report = components['schemas']['PipelinePackageCdReport'];
  type Target = components['schemas']['PipelinePackageCdTarget'] & { owner: Queue };
  type Gate = components['schemas']['PipelinePackageCdGateState'];
  type BuildEntry = components['schemas']['PipelinePackageCdBuildEntry'];
  type BuildSelection = Omit<components['schemas']['PipelinePackageCdBuildRequest'], 'requestedAt'>;
  type BuildSubmission = {request: BuildSelection; state: 'pending' | 'uncertain'};
  type RecoveryEntry = components['schemas']['PipelinePackageCdRecoveryEntry'];
  type RetrySelection = Omit<components['schemas']['PipelinePackageCdRecoveryRequest'], 'requestedAt'>;
  type RetrySubmission = { request: RetrySelection; state: 'pending' | 'uncertain' };
  type History = components['schemas']['PipelineWorkflowHistory'];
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
  type Queue = PackageCdReportSource & { report: Report | null; gates: Gate[]; recoveries: RecoveryEntry[]; builds: BuildEntry[]; available: boolean };
  const queues: Queue[] = sources.map(source => ({ ...source, report: null, gates: [], recoveries: [], builds: [], available: false }));
  const platformLabel = (queue: Queue) => queue.platform === 'darwin' ? 'Mac' : 'Windows';
  let active = true, pending = false, needsSignIn = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const reads = new Set<AbortController>();
  let savedHistory: History | null = null, historyError = '';
  const requested = new Map<string, { gate: Gate; requestedAt: number }>();
  const buildSubmissions = new Map<string, BuildSubmission>();
  const retrySubmissions = new Map<string, RetrySubmission>();
  const reviewDrafts = new Map<string, string>();
  const visible = () => active && document.visibilityState === 'visible';
  const page = () => pageRoutes.find(route => cleanPaths ? route.path === location.pathname : route.name === location.hash.slice(1));
  const short = (sha?: string) => sha?.slice(0, 12) || 'Not reported';
  const date = (value: string) => new Date(value).toLocaleString();
  const fresh = (queue = queues[0]) => {
    const report = queue.report, age = report ? Date.now() - Date.parse(report.reportedAt) : Infinity;
    return queue.available && age >= 0 && age <= Math.max(120000, (report?.intervalSeconds ?? 60) * 3000);
  };
  const gateId = (owner: string, gate: Pick<Gate, 'targetId' | 'stage'>) => owner + ':' + gate.targetId + ':' + gate.stage;
  function observedGate(owner: string, gate: Gate): Gate {
    const key = gateId(owner, gate), saved = requested.get(key);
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
    const state = ['Ready', 'Built', 'Deployed', 'Passed', 'published', 'approved', 'Retry completed'].includes(status) ? 'good' : ['Blocked', 'Failed', 'Needs attention', 'Blocked by build', 'rejected', 'Retry rejected', 'Retry uncertain'].includes(status) ? 'failed' : status === 'Paused' ? 'blocked' : running ? 'running' : '';
    return element('span', status, 'status ' + state + (running ? ' stage-activity' : ''));
  }
  function stageCard(name: string, status: string, text: string, running = false) {
    const card = element('section', undefined, 'workflow-row release-stage' + (running ? ' is-running' : ''));
    card.setAttribute('aria-label', name + ': ' + status);
    append(card, element('h3', name), statusBadge(status, running));
    if (text) append(card, element('small', text, 'workflow-detail'));
    return card;
  }
  function stepBlocker(target?: Target) {
    const blocker = target?.blocker;
    if (target && blocker?.reason === 'store-rejected' && !['building', 'deploying', 'build-failed'].includes(target.phase)) return blocker;
    return target && blocker && ['waiting', 'paused', 'attention', 'build-failed'].includes(target.phase) && !target.completedStages.includes(blocker.stage) ? blocker : undefined;
  }
  function blockerMessage(blocker: NonNullable<Target['blocker']>) {
    return {
      'command-failed': 'The package command failed. Its saved source and build are retained.',
      'app-store-version-ahead': 'The iOS candidate version is not newer than the App Store version.',
      'app-store-unavailable': 'The App Store production prerequisite could not be verified.',
      'store-rejected': 'The store rejected this exact candidate.',
    }[blocker.reason];
  }
  function deploymentStatus(target: Target, stage: string) {
    if (!fresh(target.owner)) return 'Unknown';
    const blocker = stepBlocker(target);
    if (blocker?.stage === stage && blocker.reason !== 'store-rejected') return 'Blocked';
    if (target.completedStages.includes(stage) || target.phase === 'idle' && target.deployedCommit === target.sourceCommit && target.deployedCommit) return 'Deployed';
    if (target.phase === 'deploying' && target.stage === stage) return 'Deploying';
    if (target.phase === 'attention' && target.stage === stage) return 'Blocked';
    if (target.phase === 'build-failed') return 'Blocked by build';
    const gate = target.owner.gates.find(value => value.targetId === target.id && value.stage === stage);
    if (gate?.available && gate.value?.enabled === false || target.phase === 'paused' && target.stage === stage) return 'Paused';
    if (target.phase === 'waiting' && target.stage === stage) return 'Waiting for progression setting';
    return target.phase === 'building' ? 'Waiting for build' : 'Waiting';
  }
  function stageLabel(stage: string) {
    return stage === 'build' ? 'Build' : stage === 'default' && !page()?.nativeRelease ? 'Production' : page()?.nativeRelease?.stages.find(value => value.id === stage)?.label || page()?.releaseResources?.find(resource => resource.deployStage === stage)?.name || page()?.workflowDefinitions?.find(value => value.id === stage)?.name || (stage === 'default' ? 'Deployment' : stage === 'verify-canary' ? 'Staging workflows' : stage === 'verify-production' ? 'Production workflows' : stage);
  }
  function stageStatus(target: Target, stage: string) {
    const status = deploymentStatus(target, stage);
    if (!stage.startsWith('verify-')) return status;
    if (!fresh(target.owner) || !target.sourceCommit) return 'Unknown';
    if (target.completedStages.includes(stage)) return 'Passed';
    if (target.stage === stage && ['attention', 'build-failed'].includes(target.phase)) return 'Blocked';
    return status === 'Deployed' ? 'Waiting' : status === 'Deploying' ? 'Checking' : status;
  }
  function renderHostedWorkflows(selected: PipelinePageRoute, target?: Target) {
    const box = element('section', undefined, 'workflows production'); box.setAttribute('aria-label', 'Production workflows');
    const heading = element('div', undefined, 'workflow-heading'); append(heading, element('h3', 'Workflows'));
    const stage = 'verify-production', configured = target?.stages?.includes(stage), current = fresh(target?.owner || queues[0]);
    const status = !current ? 'Unknown' : !target || !configured ? 'Setup needed' : stageStatus(target, stage);
    const text = !current ? 'Current verification progress is unavailable.' : !target ? 'One native package target is required for this verification.' : !configured ? 'Configure Production verification after Production on the original runner.' : !target.sourceCommit ? 'Waiting for the native source identity.' : 'Source ' + short(target.sourceCommit) + ' · Verification must finish before this release completes.';
    append(heading, renderArrow(configured ? target : undefined, stage));
    append(box, heading, stageCard(selected.workflowDefinitions?.find(value => value.id === stage)?.name || 'Production verification', status, text, Boolean(target && current && configured && target.phase === 'deploying' && target.stage === stage)));
    const policy = element('details', undefined, 'workflow-panel'), summary = element('summary', 'Progression settings'); append(policy, summary);
    const required = ['build', ...new Set([...(target?.stages || ['default']), stage])];
    for (const progression of required) {
      const gate = target?.owner.gates.find(value => value.targetId === target.id && value.stage === progression);
      const value = target?.owner.available && gate?.available ? gate.value : undefined;
      const row = element('div', undefined, 'workflow-row');
      append(row, element('span', stageLabel(progression)), element('span', value ? value.enabled ? 'Enabled' : 'Disabled' : 'Unavailable', 'status' + (value?.enabled === false ? ' blocked' : '')));
      append(policy, row);
    }
    append(box, policy); return box;
  }
  function renderWorkflowBox(selected: PipelinePageRoute, channel: 'canary' | 'production' | undefined, target?: Target, archived = false) {
    const box = element('section', undefined, 'workflows ' + channel), heading = element('div', undefined, 'workflow-heading');
    const name = selected.nativeRelease && !archived ? channel === 'canary' ? 'Aglit team workflows' : 'Production workflows' : archived ? 'Saved ' + channel + ' workflows' : 'Workflows';
    box.setAttribute('aria-label', selected.nativeRelease ? name : channel ? (channel === 'canary' ? 'Staging' : 'Production') + ' workflows' : 'Reported workflows');
    append(heading, element('h3', name)); if (channel && !selected.nativeRelease) append(heading, renderArrow(target, channel === 'canary' ? 'verify-canary' : 'verify-production')); append(box, heading);
    const verify = channel === 'canary' ? 'verify-canary' : 'verify-production';
    const check = channel ? selected.nativeRelease?.stages.find(stage => stage.id === verify) || (target?.stages?.includes(verify) ? {id:verify,label:stageLabel(verify)} : undefined) : undefined;
    if (check && !archived) append(box, stageCard(check.label, target?.stages?.includes(check.id) ? stageStatus(target, check.id) : 'Required', '', Boolean(target && target.stage === check.id && target.phase === 'deploying' && fresh(target.owner))));
    const history = channel && savedHistory?.packageName === selected.name ? savedHistory : null;
    const policy = history?.policies.find(value => value.channel === channel && value.flowId === (selected.name === 'mobile-app' ? 'mobile' : 'desktop'));
    for (const definition of selected.workflowDefinitions || []) {
      if (['app-store-review', 'google-play-review'].includes(definition.id)) continue;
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
  function candidateReview(storeId: 'app-store' | 'google-play', target?: Target) {
    const store = savedHistory?.packageName === 'mobile-app' ? savedHistory.mobileStores?.find(value => value.store === storeId) : undefined;
    const age = store ? Date.now() - store.checkedAt : Infinity;
    const current = !historyError && age >= 0 && age <= 180000;
    const mobile = target?.mobileRelease, candidate = mobile?.candidate;
    const bound = Boolean(target && mobile && candidate && mobile.platform === (storeId === 'app-store' ? 'ios' : 'android') && mobile.sourceCommit === target.sourceCommit && candidate.sourceCommit === target.sourceCommit);
    const candidateCurrent = Boolean(target && bound && fresh(target.owner) && !['building', 'build-failed'].includes(target.phase));
    const matched = candidateCurrent && current && store?.build === candidate?.build && (storeId === 'google-play' || store?.version === candidate?.version);
    return {store, current, candidate, bound, candidateCurrent, matched};
  }
  function renderMobileReview(storeId: 'app-store' | 'google-play', target?: Target) {
    const {store, current, candidate, bound, candidateCurrent, matched} = candidateReview(storeId, target);
    const name = storeId === 'app-store' ? 'App Store' : 'Google Play';
    const box = element('section', undefined, 'workflows lane-workflows'); box.setAttribute('aria-label', name + ' review workflow');
    const heading = element('div', undefined, 'workflow-heading');
    const candidateStatus = statusBadge(matched && store ? store.state === 'rejected' ? 'Blocked' : store.state.replace(/-/g, ' ') : 'Unverified'); candidateStatus.classList.add('candidate-review-status');
    append(heading, element('h3', 'Current candidate review'), candidateStatus);
    append(box, heading);
    if (bound && candidate) append(box, element('p', 'Candidate version ' + candidate.version + ' · Build ' + candidate.build + ' · Source ' + short(candidate.sourceCommit)));
    if (!matched) append(box, element('p', !target || !fresh(target.owner) ? 'Current package status is unavailable.' : !bound ? 'Awaiting exact candidate identity.' : !candidateCurrent ? 'Waiting for the current build outcome.' : !current ? 'A fresh store status check is required.' : 'The latest store build does not match this candidate.'));
    const latest = element('div', undefined, 'workflow-heading');
    // This observation describes the latest store version. Only the exact
    // source-bound candidate above can receive an approval/publication badge.
    append(latest, element('h4', 'Latest ' + name + ' version'), element('span', current && store ? store.state.replace(/-/g, ' ') : 'Unknown', 'status'));
    append(box, latest);
    if (!store) { append(box, element('p', historyError || 'Waiting for the store status check.')); return box; }
    append(box, element('p', 'Last checked ' + date(new Date(store.checkedAt).toISOString()) + (current ? '' : ' · Current review status unavailable')));
    append(box, element('p', 'Version ' + (store.version || 'Unknown') + ' · Build ' + (store.build || 'Unknown')));
    if (store.rawState) append(box, element('p', 'Store status: ' + store.rawState));
    if (store.state === 'rejected') {
      append(box, element('p', store.reason || 'The store API does not provide the rejection message. Open the store review to read it.', 'review-reason'));
      if (store.reason) append(box, element('small', store.reasonSource === 'operator' ? 'Reviewer message recorded by an operator for this version and build.' : 'Reviewer message from the store API.'));
      if (current && (store.version || store.build)) {
        const key = storeId + ':' + store.version + ':' + store.build;
        const form = element('details', undefined, 'review-note'), input = element('textarea');
        append(form, element('summary', store.reason ? 'Update reviewer message' : 'Record reviewer message'));
        input.maxLength = 4000; input.rows = 4; input.value = reviewDrafts.get(key) || '';
        input.setAttribute('aria-label', name + ' rejection message');
        input.oninput = () => { reviewDrafts.set(key, input.value); };
        const save = actionButton('Save reviewer message', async () => {
          if (!input.value.trim()) throw Error('Enter the reviewer message from ' + name + '.');
          const latest = savedHistory?.mobileStores?.find(value => value.store === storeId);
          const age = latest ? Date.now() - latest.checkedAt : Infinity;
          if (historyError || !latest || latest.state !== 'rejected' || latest.version !== store.version || latest.build !== store.build || age < 0 || age > 180000) throw Error('The store review changed. Refresh before recording its message.');
          await api('storeReviewNote', {store: storeId, version: store.version, build: store.build, reason: input.value.trim(), expectedCheckedAt: latest.checkedAt});
          reviewDrafts.delete(key); input.value = ''; save.blur(); await refresh();
        }, {before: () => { message.textContent = ''; }, onError: error => { message.textContent = error instanceof Error ? error.message : 'Unable to save reviewer message.'; }});
        save.disabled = needsSignIn; append(form, input, save); append(box, form);
      }
    }
    const link = element('a', 'Open ' + name + ' review ↗'); link.href = store.consoleUrl; append(box, link);
    return box;
  }
  function renderPlatformFlow(selected: PipelinePageRoute, targets: Target[]) {
    const native = selected.nativeRelease, flow = element('section', undefined, 'platform-flow');
    type MobilePlatform = NonNullable<PipelinePageRoute['mobileRelease']>['platforms'][number];
    type Lane = {name: string; queue: Queue; target?: Target; mobile?: MobilePlatform};
    const lanes: Lane[] = native ? queues.map(queue => ({ name: platformLabel(queue), queue, target: targets.find(target => target.owner === queue) }))
      : (selected.mobileRelease?.platforms || []).map(mobile => {
        const matching = targets.filter(target => target.mobileRelease ? target.mobileRelease.platform === mobile.id && target.mobileRelease.sourceCommit === target.sourceCommit : target.stages?.includes(mobile.stagingStage));
        const target = matching.length === 1 ? matching[0] : undefined;
        return {name:mobile.name,queue:target?.owner || queues[0],target,mobile};
      });
    const commits = [...new Set(targets.map(target => target.sourceCommit).filter(Boolean))];
    append(flow, stageCard('Source', lanes.every(lane => fresh(lane.queue) && lane.target?.sourceCommit) ? 'Ready' : 'Unknown', commits.length === 1 ? short(commits[0]) : lanes.map(lane => lane.name + ' · ' + short(lane.target?.sourceCommit)).join(' · ')));
    const branches = element('div', undefined, 'platform-branches');
    for (const { name, queue, target, mobile } of lanes) {
      const lane = element('section', undefined, 'platform-lane'); lane.setAttribute('aria-label', name + ' pipeline');
      if (native && !target && fresh(queue)) {
        append(lane, element('h2', name, 'platform-name'), element('p', 'Original builder configuration required.', 'muted'));
        append(branches, lane); continue;
      }
      append(lane, element('h2', name, 'platform-name'), renderArrow(target, 'build'), stageCard('Build', buildStatus(target, queue), '', Boolean(target && fresh(queue) && target.phase === 'building')));
      for (const channel of ['canary', 'production'] as const) {
        const resource = selected.releaseResources?.find(resource => resource.id === (channel === 'canary' ? mobile?.stagingResource : mobile?.productionResource));
        const stage = native ? channel === 'canary' ? 'canary' : 'default' : channel === 'canary' ? mobile?.stagingStage : mobile?.productionStage;
        const owner = stage && target?.stages?.includes(stage) ? target : undefined;
        append(lane, renderArrow(owner, stage || channel));
        const production = Boolean(mobile && channel === 'production'), supported = !production || target?.mobileRelease?.productionSupported === true;
        const reported = owner && stage ? stageStatus(owner, stage) : fresh(queue) ? 'Not configured' : 'Unknown';
        const status = production && owner && fresh(queue) && !supported ? 'Unavailable' : production && reported === 'Deployed' ? 'Submitted' : reported;
        const blocker = stepBlocker(owner);
        const text = blocker && blocker.stage === stage ? blockerMessage(blocker) : production && owner && fresh(queue) && !supported ? 'The native source has no verified production continuation. Preserve its existing upload.' : production && reported === 'Deployed' ? 'Store approval and publication are checked below.' : '';
        const card = stageCard(channel === 'canary' ? 'Canary' : 'Production', status, text, Boolean(owner && supported && fresh(queue) && owner.phase === 'deploying' && owner.stage === stage));
        const url = native ? channel === 'canary' ? native.canaryUrl : native.productionUrl : resource?.url;
        const link = url ? element('a', native ? 'GitHub releases ↗' : resource!.name + ' ↗') : element('small', resource?.name || '');
        if (url) (link as HTMLAnchorElement).href = url;
        if (native || resource) append(card, link);
        append(lane, card);
        const verify = channel === 'canary' ? 'verify-canary' : 'verify-production';
        if (native || target?.stages?.includes(verify)) {
          const checkOwner = target?.stages?.includes(verify) ? target : undefined;
          append(lane, renderArrow(checkOwner, verify));
          const workflows = stageCard('Workflows', checkOwner ? stageStatus(checkOwner, verify) : fresh(queue) ? 'Not configured' : 'Unknown', channel === 'canary' ? 'Aglit team · update, runtime and tools' : 'Demo team · update and runtime', Boolean(checkOwner && fresh(queue) && checkOwner.phase === 'deploying' && checkOwner.stage === verify));
          workflows.classList.add('lane-workflows'); append(lane, workflows);
        }
      }
      if (mobile) append(lane, renderMobileReview(mobile.productionResource, target));
      append(branches, lane);
    }
    append(flow, branches); append(detail, flow);
  }
  function renderReleaseFlow(selected: PipelinePageRoute, targets: Target[]) {
    if (selected.nativeRelease || selected.name === 'mobile-app') { renderPlatformFlow(selected, targets); return; }
    const stages = element('section', undefined, 'stages'), source = element('section', undefined, 'source');
    const mobile = selected.name === 'mobile-app', target = targets[0], shown = new Set<string>();
    const shownKey = (owner: Target, stage: string) => owner.owner.key + ':' + owner.id + ':' + stage;
    for (const owner of targets.length ? targets : [undefined]) {
      if (targets.length > 1 && owner) append(source, element('small', owner.id));
      append(source, renderSourceBuild(owner));
    }
    append(stages, source);
    for (const channel of (['canary', 'production'] as const).filter(channel => selected.releaseResources?.some(resource => resource.stage === channel))) {
      const publish = channel === 'canary' ? 'canary' : 'default';
      if (!mobile) { append(stages, renderArrow(target, publish)); if (target) shown.add(shownKey(target, publish)); }
      const stage = element('section', undefined, 'stage ' + channel), heading = element('div', undefined, 'stage-heading'), cards = element('div', undefined, 'resources');
      stage.setAttribute('aria-label', (channel === 'canary' ? 'Staging' : 'Production') + ' deployment targets');
      const resources = selected.releaseResources?.filter(value => value.stage === channel) || [];
      const reportedMobile = mobile && targets.some(owner => resources.some(resource => resource.deployStage && owner.stages?.includes(resource.deployStage)));
      const known = !mobile && Boolean(target?.stages?.includes(publish));
      const title = channel === 'canary' ? 'Canary' : 'Production';
      append(heading, element('h3', title), statusBadge(known ? stageStatus(target!, publish) : reportedMobile ? 'Reported' : fresh() ? 'Not configured' : 'Unknown'));
      append(stage, heading, cards);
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
      append(stages, stage);
      append(stages, selected.workflowDefinitions?.some(value => value.id === 'verify-production') ? renderHostedWorkflows(selected, targets.length === 1 ? target : undefined) : renderWorkflowBox(selected, channel, mobile ? undefined : target));
      for (const owner of target && !mobile ? [target] : []) shown.add(shownKey(owner, channel === 'canary' ? 'verify-canary' : 'verify-production'));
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
    if (selected.nativeRelease || selected.name === 'mobile-app') for (const channel of ['canary', 'production'] as const) append(archive, renderWorkflowBox(selected, channel, undefined, true));
    for (const job of history.jobs) append(archive, element('p', job.action + ' · ' + job.state + ' · ' + new Date(job.updatedAt).toLocaleString() + ' · ' + short(job.sourceCommit), 'mono'));
    append(detail, archive);
  }
  function renderArrow(target: Target | undefined, stage: string) {
    const queue = target?.owner, gate = target && queue?.gates.find(value => value.targetId === target.id && value.stage === stage), value = gate?.value;
    const known = queue?.available && gate?.available && value;
    const action = (value?.enabled === false ? 'Enable' : 'Disable') + ' progression into ' + stageLabel(stage);
    const toggle = actionButton('↓', async () => {
      if (!queue || !target || !gate?.available || !value) throw Error('Refresh the progression setting before editing.');
      const saved = await api('packageCdGate', { key: queue.key, targetId: target.id, stage, expectedRevision: value.revision, enabled: !value.enabled }) as Gate;
      requested.set(gateId(queue.key, saved), { gate: saved, requestedAt: Date.now() });
      queue.gates = queue.gates.map(item => item.targetId === saved.targetId && item.stage === saved.stage ? saved : item);
      render(); await refresh();
    }, { before: () => { message.textContent = ''; }, onError: error => { message.textContent = error instanceof Error ? error.message : 'Unable to update progression.'; } });
    toggle.className = 'stage-arrow ' + (known ? value.enabled ? 'enabled' : 'disabled' : 'unavailable');
    toggle.disabled = !known || needsSignIn;
    toggle.setAttribute('aria-label', known ? action : stageLabel(stage) + ' progression unavailable');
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
    const kind = target.stage === 'build' ? 'build' : target.stage?.startsWith('verify-') ? 'workflow' : 'deployment';
    const card = stageCard(platformLabel(queue) + ' · ' + (target.stage ? stageLabel(target.stage) : 'Recovery'), status, text, fresh(queue) && native?.status === 'running');
    card.setAttribute('role', 'status');
    const requestedAt = native?.requestedAt || (selectionMatches ? request?.requestedAt : undefined);
    if (requestedAt) append(card, element('small', 'Requested ' + date(requestedAt), 'muted'));
    if (failed) {
      append(card, element('small', stageLabel(target.stage!) + ' · ' + short(target.sourceCommit) + ' · Failed ' + date(target.failedAt!), 'muted'));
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
    const card=stageCard(platformLabel(queue)+' · New build',!fresh(queue)?'Unknown':native?.status==='completed'?'First cycle completed':native?.status==='active'?'Active':native?.status==='preparing'?'Preparing':native?.status==='blocked'?'Held':request?'Pending':canBuild?'Available':'Unavailable',text,fresh(queue)&&native?.status==='preparing');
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
      append(history,summary,element('p',stageLabel(held.stage)+' · '+date(held.failedAt)+' · '+held.phase+'. Its outcome remains held; this new build does not retry or complete it.','muted'),element('small','Completed stages: '+(held.completedStages.map(stageLabel).join(', ')||'None'),'muted'));append(card,history);
    }
    return card;
  }
  function buildStatus(target?: Target, queue = target?.owner || queues[0]) {
    const beforeBuild = target?.stage === 'build' && ['paused', 'waiting'].includes(target.phase);
    const built = target && !beforeBuild && (['ready', 'deploying', 'paused', 'waiting', 'attention'].includes(target.phase) || target.phase === 'idle' && Boolean(target.deployedCommit));
    return !fresh(queue) ? 'Unknown' : !target ? 'Not configured' : target.phase === 'building' ? 'Building' : stepBlocker(target)?.stage === 'build' || target.phase === 'build-failed' || target.phase === 'attention' && target.stage === 'build' ? 'Blocked' : beforeBuild ? target.phase === 'paused' ? 'Paused' : 'Waiting for progression setting' : built ? 'Built' : 'Waiting';
  }
  function renderSourceBuild(target?: Target) {
    const workflow = element('div', undefined, 'release-workflow'), building = Boolean(target && fresh(target.owner) && target.phase === 'building');
    append(workflow, stageCard('Source', target && fresh(target.owner) && target.sourceCommit ? 'Ready' : 'Unknown', short(target?.sourceCommit)), renderArrow(target, 'build'));
    append(workflow, stageCard('Build', buildStatus(target), target?.startedAt ? 'Started ' + date(target.startedAt) : '', building));
    return workflow;
  }
  function pipelineState(selected: PipelinePageRoute) {
    const visibleQueues = selected.nativeRelease ? queues.filter(queue => selected.nativeRelease!.platforms.includes(platformLabel(queue))) : queues.filter(queue => queue.platform === 'darwin');
    const groups = visibleQueues.map(queue => ({ queue, targets: (queue.report?.targets.filter(target => target.packageName === selected.releasePackageName) || []).map(target => ({ ...target, owner: queue })) }));
    const targets = groups.flatMap(group => group.targets);
    const blockers: string[] = [];
    let setupNeeded = false, failedStep = false;
    const stageName = (stage: string) => selected.nativeRelease?.stages.find(value => value.id === stage)?.label || selected.workflowDefinitions?.find(value => value.id === stage)?.name || (stage === 'build' ? 'Build' : stage === 'default' || stage === 'production' ? 'Production' : stage === 'testflight' ? 'TestFlight' : stage === 'internal' ? 'Internal testing' : stage);
    const setup = (reason: string) => { setupNeeded = true; blockers.push(reason); };
    const inspect = (target: Target, name: string, stages: string[], exact: boolean) => {
      const actual = target.stages || [];
      if (!stages.length || !actual.length) setup(name + ': release stage configuration is missing.');
      else if (exact ? JSON.stringify(actual) !== JSON.stringify(stages) : stages.some((stage, index) => !actual.includes(stage) || index > 0 && actual.indexOf(stage) <= actual.indexOf(stages[index - 1]))) {
        setup(name + ': configure ' + stages.map(stageName).join(' → ') + ' in order.');
      }
      const blocker = stepBlocker(target);
      if (blocker) { failedStep = true; blockers.push(name + ': ' + stageName(blocker.stage) + ' blocked. ' + blockerMessage(blocker)); }
      else if (target.phase === 'build-failed' || target.phase === 'attention') { failedStep = true; blockers.push(name + ': ' + stageName(target.stage || 'build') + (target.phase === 'attention' ? ' needs inspection.' : ' failed.')); }
      for (const stage of ['build', ...actual]) {
        const gate = target.owner.gates.find(value => value.targetId === target.id && value.stage === stage);
        if (!gate?.available || !gate.value) blockers.push(name + ': ' + stageName(stage) + ' progression status is unavailable.');
        else if (gate.value.enabled !== true) blockers.push(name + ': ' + stageName(stage) + ' progression is disabled.');
      }
    };
    for (const { queue, targets: owned } of groups) {
      const name = platformLabel(queue);
      const runner = queue.key === 'package-cd:agle' ? 'Agle (Mac)' : queue.key === 'package-cd:eglit' ? 'Eglit (Windows)' : name;
      if (!fresh(queue)) {
        const status = !queue.available ? 'is unavailable' : !queue.report ? 'has not been reported' : 'is not current';
        blockers.push('Current status from the original ' + runner + ' runner ' + status + '. Workflow progress is unknown.'); continue;
      }
      if (selected.mobileRelease) {
        for (const platform of selected.mobileRelease.platforms) {
          const matching = owned.filter(target => target.mobileRelease ? target.mobileRelease.platform === platform.id && target.mobileRelease.sourceCommit === target.sourceCommit : target.stages?.includes(platform.stagingStage));
          if (matching.length !== 1) { setup(platform.name + ': ' + (matching.length ? 'one unambiguous native target is required.' : 'native target is not configured.')); continue; }
          const target = matching[0], capability = target.mobileRelease;
          inspect(target, platform.name, [platform.stagingStage, platform.productionStage], true);
          if (!capability) setup(platform.name + ': verified production continuation has not been reported for this source.');
          else if (capability.productionSupported !== true) setup(platform.name + ': this source has no verified production continuation. Preserve its existing upload.');
          const review = candidateReview(platform.productionResource, target);
          if (review.matched && review.store?.state === 'rejected' && stepBlocker(target)?.reason !== 'store-rejected') { failedStep = true; blockers.push(platform.name + ': the store rejected this exact candidate.' + (review.store.reason ? ' ' + review.store.reason : '')); }
        }
      } else {
        if (owned.length !== 1) { setup(name + ': ' + (owned.length ? 'one unambiguous package target is required.' : 'package target is not configured.')); continue; }
        const stages = selected.nativeRelease?.stages.map(stage => stage.id) || [...new Set([...(selected.releaseResources?.flatMap(resource => resource.deployStage ? [resource.deployStage] : []) || []), ...(selected.workflowDefinitions?.filter(value => value.id === 'verify-production').map(value => value.id) || [])])];
        inspect(owned[0], name, stages, Boolean(selected.nativeRelease));
      }
    }
    const configured = groups.length > 0 && blockers.length === 0;
    if (!groups.length) blockers.push('Required native runner configuration is missing.');
    return { visibleQueues, targets, blockers, label: configured ? 'Continuous deployment' : failedStep ? 'Blocked' : setupNeeded ? 'Setup needed' : 'Blocked', style: configured ? 'good' : 'blocked', reason: configured ? 'All required build and release progressions are enabled.' : blockers.join(' ') };
  }
  function cdBadge(selected: PipelinePageRoute) {
    const state = pipelineState(selected), badge = element('span', state.label, 'status cd-badge ' + state.style);
    badge.title = state.reason; return badge;
  }
  function render() {
    const selected = page();
    // Polling still updates observations, but must not replace an active editor.
    if (selected?.name === 'mobile-app' && detail.contains(document.activeElement) && document.activeElement?.closest('.review-note')) {
      const current = pipelineState(selected);
      badge.textContent = current.label; badge.title = current.reason; badge.className = 'status cd-badge ' + current.style;
      // Preserve the editor without retaining an approval badge across a fresh
      // report or an expired observation while rendering is deferred.
      for (const status of detail.querySelectorAll<HTMLElement>('.candidate-review-status')) { status.textContent = 'Unverified'; status.className = 'status candidate-review-status'; }
      return;
    }
    list.hidden = Boolean(selected); detail.hidden = !selected;
    title.textContent = selected?.name || 'Pipelines'; back.hidden = !selected; separator.hidden = !selected;
    description.textContent = selected?.description || ''; description.hidden = !selected?.description;
    refreshButton.hidden = false; badge.hidden = !selected;
    list.replaceChildren(); detail.replaceChildren();
    if (!selected) {
      const nav = element('nav', undefined, 'pipeline-list'); nav.setAttribute('aria-label', 'Pipelines');
      for (const route of pageRoutes) {
        const link = element('a', undefined, 'list-row'); link.href = 'https://pipelines.aglit.ai' + route.path;
        const copy = element('span', undefined, 'pipeline-copy'); append(copy, element('strong', route.name), element('small', route.description, 'pipeline-description'));
        const arrow = element('span', '→', 'list-arrow'); arrow.setAttribute('aria-hidden', 'true'); append(link, copy, cdBadge(route), arrow); append(nav, link);
      }
      append(list, nav); return;
    }
    const { visibleQueues, targets, blockers, label, style, reason } = pipelineState(selected);
    badge.textContent = label; badge.title = reason; badge.className = 'status cd-badge ' + style;
    if (blockers.length) {
      const reasons = element('ul', undefined, 'muted'); reasons.setAttribute('aria-label', 'Continuous deployment blockers');
      for (const reason of blockers) append(reasons, element('li', reason));
      append(detail, reasons);
    }
    for (const queue of visibleQueues) append(detail, element('p', (selected.nativeRelease ? platformLabel(queue) + ' · ' : '') + (queue.report ? (fresh(queue) ? 'Reported ' : 'Last reported · current progress unknown · ') + date(queue.report.reportedAt) : 'Current release status is not available yet.'), 'muted'));
    renderReleaseFlow(selected, targets);
    for (const target of targets) { const recovery = renderRecovery(target); if (recovery) append(detail, recovery); }
    for (const target of targets) { const build=renderNewBuild(target); if(build)append(detail,build); }
    renderSavedHistory(selected);
  }
  function schedule() {
    clearTimeout(timer);
    if (visible() && !needsSignIn) timer = setTimeout(() => { void refresh(); }, 15000);
  }
  async function refresh() {
    if (pending || !visible() || needsSignIn) return;
    pending = true; refreshButton.disabled = true; sync.textContent = 'Updating…';
    try {
      const selected = page();
      const results = await Promise.allSettled([...queues.map(queue => api('packageCd', undefined, '?key=' + encodeURIComponent(queue.key))), (selected?.nativeRelease || selected?.name === 'mobile-app')
        ? api('workflowHistory', undefined, '?package=' + encodeURIComponent(selected.releasePackageName!.split('/').pop()!)) : Promise.resolve(null)]);
      if (!visible()) return;
      const history = results[queues.length];
      if (history.status === 'fulfilled') { savedHistory = history.value as History | null; historyError = ''; }
      else historyError = 'Saved workflows unavailable. Refresh to retry.';
      for (const [index, queue] of queues.entries()) {
        const result = results[index];
        if (result.status === 'rejected') { queue.available = false; continue; }
        const value = result.value as { key: string; report: Report | null; gates: Gate[]; recoveries?: RecoveryEntry[]; builds?: BuildEntry[] };
        if (!value || value.key !== queue.key || !Array.isArray(value.gates) || value.report !== null && !Array.isArray(value.report?.targets)) { queue.available = false; continue; }
        queue.report = value.report; queue.gates = value.gates.map(gate => observedGate(queue.key, gate)); queue.recoveries = Array.isArray(value.recoveries) ? value.recoveries : []; queue.builds = Array.isArray(value.builds) ? value.builds : []; queue.available = true;
      }
      message.textContent = ''; sync.textContent = queues.every(queue => queue.available) ? 'Updated ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Some reports unavailable'; render();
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
