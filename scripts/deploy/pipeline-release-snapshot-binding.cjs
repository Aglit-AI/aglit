'use strict';
const path = require('node:path');
const { need, canonical } = require('./package-evidence-path.cjs');
const runPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const kind = 'aglit-pipeline-desktop-release-snapshot-v1';
function binding({ snapshotRoot, runId, sourceRoot, sourceCommit, platform, scopes, requireWindowsInput = false }) {
  need(runPattern.test(runId || '') && /^[a-f0-9]{40}$/.test(sourceCommit || '') &&
    ['mac', 'win'].includes(platform) && Array.isArray(scopes) && scopes.length > 0 &&
    scopes.every(scope => ['default', 'staging'].includes(scope)) && new Set(scopes).size === scopes.length,
  'Exact Desktop build snapshot identity required');
  canonical(snapshotRoot);
  need(typeof sourceRoot === 'string' && path.isAbsolute(sourceRoot) && path.normalize(sourceRoot) === sourceRoot,
    'Original Desktop source path required');
  need(snapshotRoot !== sourceRoot && !snapshotRoot.startsWith(sourceRoot + path.sep) &&
    !sourceRoot.startsWith(snapshotRoot + path.sep), 'Snapshot storage must be separate from the run checkout');
  need(typeof requireWindowsInput === 'boolean' && (!requireWindowsInput || platform === 'win'), 'Windows snapshot evidence requires a Windows build');
  return { directory: path.join(snapshotRoot, runId), identity: { kind, runId, sourceRoot, sourceCommit, platform, scopes: [...scopes].sort(),
    ...(requireWindowsInput ? { requireWindowsInput } : {}) } };
}
function buildSnapshotOptions({cacheDirectory, runId, sourceRoot, sourceCommit, platform, scope}) {
  need(typeof cacheDirectory === 'string' && path.isAbsolute(cacheDirectory) &&
    path.normalize(cacheDirectory) === cacheDirectory, 'Original Desktop Pipeline cache required');
  const relativeSource = path.relative(cacheDirectory, sourceRoot).split(path.sep).join('/');
  need(/^builds\/[a-z0-9]+-[a-z0-9_]+-node[1-9][0-9]*\/reusable-v1\/source$/.test(relativeSource),
    'Original Desktop Pipeline checkout required');
  // An older paired run has one immutable directory. Separate Windows builds
  // must never replace each other's evidence or need the other payload.
  need(scope === undefined || (platform === 'win' && ['staging', 'default'].includes(scope)),
    'Invalid Windows Desktop snapshot scope');
  const directory = scope ? 'desktop-release-snapshots-' + scope : 'desktop-release-snapshots';
  return {snapshotRoot:path.join(cacheDirectory, directory), runId, sourceRoot, sourceCommit, platform,
    scopes:scope ? [scope] : platform === 'mac' ? ['staging'] : ['default', 'staging'], requireWindowsInput:platform === 'win'};
}
function publicationSourceDirectory(context) {
  const options = buildSnapshotOptions(context);
  binding(options);
  return path.join(context.cacheDirectory, 'desktop-release-publications', context.runId, 'source');
}

const publicationBindingVariable = 'AGLIT_PIPELINE_DESKTOP_PUBLICATION_BINDING';

function publicationBinding(context, evidence, sourceRoot) {
  const {runId, sourceCommit, platform} = buildSnapshotOptions(context);
  need(sourceRoot === publicationSourceDirectory(context), 'Original isolated Desktop publication checkout required');
  need(evidence && Object.keys(evidence).sort().join(',') === 'kind,platform,runId,sha256,sourceCommit' &&
    evidence.kind === kind && evidence.runId === runId && evidence.sourceCommit === sourceCommit &&
    evidence.platform === platform && typeof evidence.sha256 === 'string' && /^[a-f0-9]{64}$/.test(evidence.sha256),
    'Original run-bound Desktop publication snapshot required');
  return JSON.stringify({sourceRoot: context.sourceRoot, evidence});
}

function publicationBindingFromEnvironment(environment, sourceRoot, platform) {
  const raw = environment[publicationBindingVariable];
  if (raw === undefined) return;
  need(typeof raw === 'string' && raw.length <= 8192, 'Invalid Desktop Pipeline publication binding');
  const value = JSON.parse(raw);
  need(value && Object.keys(value).sort().join(',') === 'evidence,sourceRoot' &&
    typeof value.sourceRoot === 'string', 'Invalid Desktop Pipeline publication binding');
  const context = {cacheDirectory: environment.AGLIT_PIPELINE_CACHE_DIRECTORY, runId: environment.AGLIT_PIPELINE_RUN_ID,
    sourceCommit: environment.AGLIT_PIPELINE_SOURCE_COMMIT, sourceRoot: value.sourceRoot, platform};
  publicationBinding(context, value.evidence, sourceRoot);
  return {context, evidence: value.evidence};
}
module.exports = { kind, binding, buildSnapshotOptions, publicationSourceDirectory, publicationBindingVariable,
  publicationBinding, publicationBindingFromEnvironment };
