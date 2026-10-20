'use strict';
const packageCdReportSources = Object.freeze([{key:'package-cd:agle',platform:'darwin'},{key:'package-cd:eglit',platform:'win32'}].map(Object.freeze));
const packageCdRunner = Object.freeze({
  id: 'eglit', key: 'package-cd:eglit', platform: 'win32',
  origin: 'https://pipelines.aglit.ai', credentialKey: 'package-cd-credential:eglit',
  targets: Object.freeze({'desktop-app-win':'@aglit-ai/desktop-app','host-app-win':'@aglit-ai/host-app'}),
  stages: Object.freeze(['build','canary','verify-canary','default','verify-production']),
});
const packageCdRunnerToken = /^pcd_[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
function parsePackageCdRunnerGate(text) {
  if(typeof text!=='string'||text.length>1024)throw Error('Invalid runner gate');
  const value=JSON.parse(text);
  if(closed(value,['revision','enabled'])&&Object.keys(value).length===2&&value.revision===0&&value.enabled===true)return parsePackageCdGate(null);
  return parsePackageCdGate(text);
}
function parsePackageCdRunnerReport(text) {
  const report = parsePackageCdReport(text);
  if (report.mobileStores !== undefined) throw Error('Windows runner cannot report mobile stores');
  // JSON.parse otherwise silently accepts a duplicate property (including escaped names).
  const stack = [], tokens = text.match(/"(?:[^"\\]|\\.)*"|[{}\[\]:,]/g) || [];
  for (let i=0;i<tokens.length;i++) {
    const token=tokens[i];
    if(token==='{') stack.push(new Set());
    else if(token==='[') stack.push(null);
    else if(token==='}'||token===']') stack.pop();
    else if(token.startsWith('"')&&tokens[i+1]===':') {
      const key=JSON.parse(token), keys=stack[stack.length-1];
      if(!keys||keys.has(key)) throw Error('Duplicate report property');
      keys.add(key);
    }
  }
  if(report.targets.length>2) throw Error('Invalid runner targets');
  for(const target of report.targets) {
    if(!Object.hasOwn(packageCdRunner.targets,target.id)||packageCdRunner.targets[target.id]!==target.packageName||!target.stages||target.stages.some(stage=>stage==='build'||!packageCdRunner.stages.includes(stage))||target.completedStages.some(stage=>!target.stages.includes(stage))||target.stage!==undefined&&target.stage!=='build'&&!target.stages.includes(target.stage)) throw Error('Invalid runner scope');
  }
  return report;
}
// Shared closed public shape. Never admit runner paths, logs, signatures or errors.
const phases = ['not-run', 'idle', 'building', 'ready', 'deploying', 'paused', 'waiting', 'build-failed', 'attention'];
const name = /^[a-z0-9][a-z0-9-]{0,63}$/;
const commit = /^[a-f0-9]{40}$/;
const times = ['startedAt', 'completedAt', 'failedAt', 'checkedAt'];
const fields = ['id', 'packageName', 'phase', 'completedStages', 'sourceCommit', 'deployedCommit', 'observedCommit', 'stage', 'stages', 'gateObservations', 'recoverySupported', 'recoveryVersion', 'recovery', 'blocker', 'mobileRelease', 'buildCurrentSource', 'buildCurrent', 'retainedFailure', ...times];
const closed = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(key => keys.includes(key));
const timestamp = value => typeof value === 'string' && value.length <= 32 && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value) && Number.isFinite(Date.parse(value));
const recoveryId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const recoveryReasons = ['interrupted', 'stale-state', 'source-changed', 'configuration-changed', 'retry-failed', 'publication-unconfirmed', 'native-work-active', 'reconciliation-unavailable'];
function packageCdBuildKey(key, targetId) {
  if (key !== 'package-cd:agle') throw Error('Mac build scope required');
  packageCdGateKey(key, targetId, 'build');
  return 'package-cd-build:agle:' + targetId;
}
function parsePackageCdBuildRequest(text) {
  if (typeof text !== 'string' || text.length > 4096) throw Error('Invalid package CD build intent');
  const value = JSON.parse(text);
  if (value === null) return null;
  const keys = ['requestId', 'action', 'targetId', 'sourceCommit', 'stage', 'failedAt', 'buildSourceCommit', 'requestedAt'];
  const properties = [...text.matchAll(/("(?:[^"\\]|\\.)*")\s*:/g)].map(match => JSON.parse(match[1]));
  if (!closed(value, keys) || Object.keys(value).length !== keys.length || properties.length !== keys.length || new Set(properties).size !== properties.length ||
      (typeof value.requestId !== 'string' || !recoveryId.test(value.requestId)) || value.action !== 'build-current' || typeof value.targetId !== 'string' || !name.test(value.targetId) ||
      (typeof value.sourceCommit !== 'string' || !commit.test(value.sourceCommit)) || (typeof value.buildSourceCommit !== 'string' || !commit.test(value.buildSourceCommit)) || value.sourceCommit === value.buildSourceCommit ||
      typeof value.stage !== 'string' || !name.test(value.stage) || value.targetId === 'web-app' && !['build', 'default'].includes(value.stage) || !timestamp(value.failedAt) || !timestamp(value.requestedAt)) throw Error('Invalid package CD build intent');
  return value;
}
function parsePackageCdBuildStatus(value) {
  if (!closed(value, ['requestId', 'status', 'sourceCommit', 'requestedAt', 'reason']) || (typeof value.requestId !== 'string' || !recoveryId.test(value.requestId)) ||
      !['preparing', 'active', 'completed', 'blocked'].includes(value.status) || (typeof value.sourceCommit !== 'string' || !commit.test(value.sourceCommit)) || !timestamp(value.requestedAt) ||
      (value.status === 'blocked') !== (value.reason !== undefined) || value.reason !== undefined &&
      !['interrupted', 'stale-state', 'source-changed', 'configuration-changed', 'preparation-failed', 'native-work-active', 'reconciliation-unavailable'].includes(value.reason)) throw Error('Invalid package CD build status');
  return value;
}
function parseRetainedFailure(value) {
  if (!closed(value, ['sourceCommit', 'stage', 'failedAt', 'phase', 'completedStages']) || Object.keys(value).length !== 5 || (typeof value.sourceCommit !== 'string' || !commit.test(value.sourceCommit)) ||
      typeof value.stage !== 'string' || !name.test(value.stage) || !timestamp(value.failedAt) || !['attention', 'build-failed'].includes(value.phase) ||
      !Array.isArray(value.completedStages) || value.completedStages.length > 16 || new Set(value.completedStages).size !== value.completedStages.length ||
      value.completedStages.some(stage => typeof stage !== 'string' || !name.test(stage))) throw Error('Invalid retained package failure');
  return value;
}
function packageCdRecoveryKey(key, targetId) {
  packageCdGateKey(key, targetId, 'build');
  return 'package-cd-recovery:' + key.slice('package-cd:'.length) + ':' + targetId;
}
function parsePackageCdRecoveryRequest(text) {
  if (typeof text !== 'string' || text.length > 4096) throw Error('Invalid package CD recovery request');
  const value = JSON.parse(text);
  if (value === null) return null;
  const keys = ['requestId', 'action', 'targetId', 'sourceCommit', 'stage', 'failedAt', 'requestedAt'];
  // This is a flat closed record; reject duplicate/escaped property spellings too.
  const properties = [...text.matchAll(/("(?:[^"\\]|\\.)*")\s*:/g)].map(match => JSON.parse(match[1]));
  if (!closed(value, keys) || Object.keys(value).length !== keys.length || new Set(properties).size !== properties.length ||
      (typeof value.requestId !== 'string' || !recoveryId.test(value.requestId)) || value.action !== 'retry' || typeof value.targetId !== 'string' || !name.test(value.targetId) ||
      (typeof value.sourceCommit !== 'string' || !commit.test(value.sourceCommit)) || typeof value.stage !== 'string' || !name.test(value.stage) || !timestamp(value.failedAt) || !timestamp(value.requestedAt)) throw Error('Invalid package CD recovery request');
  return value;
}
function parsePackageCdRecoveryStatus(value) {
  if (!closed(value, ['requestId', 'status', 'requestedAt', 'reason', 'completedAt']) || (typeof value.requestId !== 'string' || !recoveryId.test(value.requestId)) ||
      !['running', 'deferred', 'completed', 'blocked'].includes(value.status) || !timestamp(value.requestedAt) ||
      value.reason !== undefined && !recoveryReasons.includes(value.reason) ||
      (value.status === 'running' ? value.completedAt !== undefined || value.reason !== undefined : !timestamp(value.completedAt)) ||
      (value.status === 'blocked') !== (value.reason !== undefined)) throw Error('Invalid package CD recovery status');
  return value;
}
function packageCdGateKey(key, targetId, stage) {
  if (typeof key !== 'string' || !/^package-cd:[a-z0-9][a-z0-9-]{0,63}$/.test(key) || typeof targetId !== 'string' || !name.test(targetId) || typeof stage !== 'string' || !name.test(stage)) throw Error('Invalid package CD gate scope');
  return 'package-cd-gate:' + key.slice('package-cd:'.length) + ':' + targetId + ':' + stage;
}
function parsePackageCdGate(text) {
  if (text === null) return { revision: 0, enabled: true };
  if (typeof text !== 'string' || text.length > 1024) throw Error('Invalid package CD gate');
  const value = JSON.parse(text);
  if (!closed(value, ['revision', 'enabled', 'updatedAt']) || !Number.isSafeInteger(value.revision) || value.revision < 1 || value.revision >= Number.MAX_SAFE_INTEGER || typeof value.enabled !== 'boolean' || !timestamp(value.updatedAt)) throw Error('Invalid package CD gate');
  return value;
}
function parsePackageCdGateChange(value) {
  if (!closed(value, ['key', 'targetId', 'stage', 'expectedRevision', 'enabled']) || !Number.isSafeInteger(value.expectedRevision) || value.expectedRevision < 0 || value.expectedRevision >= Number.MAX_SAFE_INTEGER - 1 || typeof value.enabled !== 'boolean') throw Error('Invalid package CD gate change');
  packageCdGateKey(value.key, value.targetId, value.stage);
  return value;
}
function packageCdGateStages(target) {
  return [...(target.gateObservations?.some(gate => gate.stage === 'build') ? ['build'] : []), ...(target.stages || []).filter(stage => stage !== 'build')];
}
function parseMobileStoreObservations(value) {
  if (!Array.isArray(value) || value.length > 2) throw Error('Invalid mobile store observations');
  const urls = {'app-store':'https://appstoreconnect.apple.com/apps/6754395814/distribution/reviewsubmissions','google-play':'https://play.google.com/console'};
  const identity = (part, max) => part === null || typeof part === 'string' && part.length > 0 && part.length <= max && !/[\u0000-\u001f]/.test(part);
  const seen = new Set();
  for (const item of value) {
    if (!closed(item, ['store','checkedAt','state','version','build','rawState','reason','reasonSource','consoleUrl']) || Object.keys(item).length !== 9 ||
        !Object.hasOwn(urls, item.store) || seen.has(item.store) || !Number.isSafeInteger(item.checkedAt) || item.checkedAt < 0 || item.checkedAt > 8640000000000000 ||
        !['unknown','draft','waiting-for-review','in-review','rejected','approved','published'].includes(item.state) ||
        !identity(item.version, 64) || !identity(item.build, 32) || !identity(item.rawState, 96) ||
        !(item.reason === null || typeof item.reason === 'string' && item.reason.trim().length > 0 && item.reason.length <= 4000 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(item.reason)) ||
        !['store-api','unavailable'].includes(item.reasonSource) || (item.reason === null) !== (item.reasonSource === 'unavailable') ||
        item.state !== 'unknown' && item.rawState === null || item.consoleUrl !== urls[item.store]) throw Error('Invalid mobile store observation');
    seen.add(item.store);
  }
  // A saved observation may age without invalidating unrelated queue statuses.
  // Freshness is checked when using the decision, never rewritten on read.
  return value;
}
function parsePackageCdReport(text) {
  if (typeof text !== 'string' || text.length > 65536) throw Error('Invalid package CD report');
  const report = JSON.parse(text);
  if (!closed(report, ['reportedAt', 'intervalSeconds', 'targets', 'mobileStores']) || !timestamp(report.reportedAt) || !Number.isInteger(report.intervalSeconds) || report.intervalSeconds < 15 || report.intervalSeconds > 3600 || !Array.isArray(report.targets) || report.targets.length > 32) throw Error('Invalid package CD report');
  if (report.mobileStores !== undefined) parseMobileStoreObservations(report.mobileStores);
  const ids = new Set();
  for (const target of report.targets) {
    if (!closed(target, fields) || typeof target.id !== 'string' || !name.test(target.id) || ids.has(target.id) || typeof target.packageName !== 'string' || target.packageName.length > 128 || !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(target.packageName) || !phases.includes(target.phase) || !Array.isArray(target.completedStages) || target.completedStages.length > 16 || new Set(target.completedStages).size !== target.completedStages.length || target.completedStages.some(stage => typeof stage !== 'string' || !name.test(stage))) throw Error('Invalid package CD target');
    if (target.stages !== undefined && (!Array.isArray(target.stages) || !target.stages.length || target.stages.length > 16 || new Set(target.stages).size !== target.stages.length || target.stages.some(stage => typeof stage !== 'string' || !name.test(stage)))) throw Error('Invalid package CD stages');
    if (target.gateObservations !== undefined) {
      if (!Array.isArray(target.gateObservations) || target.gateObservations.length > 17 || new Set(target.gateObservations.map(gate => gate.stage)).size !== target.gateObservations.length) throw Error('Invalid package CD gate observations');
      for (const gate of target.gateObservations) if (!closed(gate, ['stage', 'observedAt', 'revision', 'enabled']) || typeof gate.stage !== 'string' || !name.test(gate.stage) || (gate.stage !== 'build' && !target.stages?.includes(gate.stage)) || !timestamp(gate.observedAt) || (gate.revision === undefined) !== (gate.enabled === undefined) || gate.revision !== undefined && (!Number.isSafeInteger(gate.revision) || gate.revision < 0 || gate.revision >= Number.MAX_SAFE_INTEGER || typeof gate.enabled !== 'boolean')) throw Error('Invalid package CD gate observation');
    }
    if (target.buildCurrentSource !== undefined && (!closed(target.buildCurrentSource, ['sourceCommit', 'checkedAt']) || Object.keys(target.buildCurrentSource).length !== 2 || (typeof target.buildCurrentSource.sourceCommit !== 'string' || !commit.test(target.buildCurrentSource.sourceCommit)) || !timestamp(target.buildCurrentSource.checkedAt))) throw Error('Invalid current build source');
    if (target.buildCurrent !== undefined) parsePackageCdBuildStatus(target.buildCurrent);
    if (target.retainedFailure !== undefined) parseRetainedFailure(target.retainedFailure);
    if (target.recoverySupported !== undefined && target.recoverySupported !== true) throw Error('Invalid package CD recovery capability');
    if (target.recoveryVersion !== undefined && (target.recoveryVersion !== 2 || target.recoverySupported !== true)) throw Error('Invalid package CD recovery version');
    if (target.recovery !== undefined) parsePackageCdRecoveryStatus(target.recovery);
    if (target.mobileRelease !== undefined) {
      const mobile = target.mobileRelease;
      if (target.packageName !== '@aglit-ai/mobile-app' || !closed(mobile, ['version', 'platform', 'sourceCommit', 'stagingStage', 'productionStage', 'productionSupported', 'candidate']) || Object.keys(mobile).length !== (mobile.candidate === undefined ? 6 : 7) ||
          mobile.version !== 1 || !['ios', 'android'].includes(mobile.platform) || mobile.sourceCommit !== target.sourceCommit || !commit.test(mobile.sourceCommit) ||
          mobile.stagingStage !== (mobile.platform === 'ios' ? 'testflight' : 'internal') || mobile.productionStage !== 'production' || typeof mobile.productionSupported !== 'boolean') throw Error('Invalid mobile release capability');
      if (mobile.candidate !== undefined) {
        const candidate = mobile.candidate;
        if (!closed(candidate, ['sourceCommit', 'version', 'build']) || Object.keys(candidate).length !== 3 || candidate.sourceCommit !== mobile.sourceCommit ||
            typeof candidate.version !== 'string' || candidate.version.length > 64 || !/^\d+\.\d+\.\d+$/.test(candidate.version) ||
            typeof candidate.build !== 'string' || candidate.build.length > 32 || !/^[1-9][0-9]*$/.test(candidate.build)) throw Error('Invalid mobile candidate identity');
      }
    }
    if(target.blocker!==undefined){
      const blocker=target.blocker;
      if(!closed(blocker,['stage','reason'])||Object.keys(blocker).length!==2||typeof blocker.stage!=='string'||!name.test(blocker.stage)||
        blocker.stage!=='build'&&!target.stages?.includes(blocker.stage)||!['command-failed','app-store-version-ahead','app-store-unavailable','store-rejected'].includes(blocker.reason)||
        blocker.reason==='command-failed'&&(target.stage!==blocker.stage||!timestamp(target.failedAt))||
        blocker.reason==='store-rejected'&&(target.packageName!=='@aglit-ai/mobile-app'||!target.mobileRelease?.candidate||blocker.stage!=='production')||
        ['app-store-version-ahead','app-store-unavailable'].includes(blocker.reason)&&(target.packageName!=='@aglit-ai/mobile-app'||target.mobileRelease?.platform!=='ios'||!['build','production'].includes(blocker.stage)))throw Error('Invalid package CD blocker');
    }
    for (const key of ['sourceCommit', 'deployedCommit', 'observedCommit']) if (target[key] !== undefined && (typeof target[key] !== 'string' || !commit.test(target[key]))) throw Error('Invalid package CD commit');
    if (target.stage !== undefined && (typeof target.stage !== 'string' || !name.test(target.stage))) throw Error('Invalid package CD stage');
    for (const key of times) if (target[key] !== undefined && !timestamp(target[key])) throw Error('Invalid package CD timestamp');
    ids.add(target.id);
  }
  return report;
}
module.exports = { packageCdBuildKey, parsePackageCdBuildRequest, parsePackageCdBuildStatus, parseRetainedFailure, packageCdRunner, packageCdRunnerToken, parsePackageCdRunnerReport, parsePackageCdRunnerGate, packageCdReportSources, parsePackageCdReport, parseMobileStoreObservations, packageCdGateKey, parsePackageCdGate, parsePackageCdGateChange, packageCdGateStages, packageCdRecoveryKey, parsePackageCdRecoveryRequest, parsePackageCdRecoveryStatus };
