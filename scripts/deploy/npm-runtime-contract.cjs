'use strict';
// Public data only. Authority remains with the original native producer.
const schema = require('./npm-desktop-runtime.schema.json');
const release = require('./github-package-contract.cjs');
const need = (value, message) => { if (!value) throw Error(message); };
const diagnosticCode = reason => `NPM_RUNTIME_${reason}`;
function rule(value) {
  if (value.oneOf) return {oneOf: value.oneOf.map(rule)};
  if (value.$ref?.startsWith('#/$defs/')) return rule(schema.$defs[value.$ref.slice(8)]);
  if (value.$ref === 'github-package-release.schema.json') return require('./github-package-release.schema.json');
  return {...value, ...(value.properties ? {properties: Object.fromEntries(Object.entries(value.properties).map(([key, item]) => [key, rule(item)]))} : {}), ...(value.items ? {items: rule(value.items)} : {})};
}
const descriptorRule = rule(schema), qualificationRule = rule(schema.$defs.qualification);
const additionalTargets = Object.freeze(['darwin-x64', 'linux-x64', 'linux-arm64']);
const platformKey = platform => {
  if (additionalTargets.includes(platform)) return platform;
  need(['mac', 'win'].includes(platform), 'NPM_RUNTIME_PLATFORM');
  return platform === 'mac' ? 'darwin-arm64' : 'win32-x64';
};
const targetFor = platform => {
  const [os, cpu] = platformKey(platform).split('-');
  return {os, cpu};
};
const environmentName = identity => {
  need(identity === undefined || release.fields(identity, require('./desktop-release-environment.schema.json')), 'NPM_RUNTIME_ENVIRONMENT');
  return identity?.environment;
};
const runtimeVersion = (version, platform, stagingSource, identity) => {
  need(/^\d+\.\d+\.\d+$/.test(version) && (stagingSource === undefined || /^[a-f0-9]{40}$/.test(stagingSource)), 'NPM_RUNTIME_VERSION');
  return version + '-runtime.' + platformKey(platform) + (environmentName(identity) ? '.environment-' + identity.environment : '') + (stagingSource === undefined ? '' : '.staging.' + stagingSource.slice(0,12));
};
// Keep the unscoped Mac staging artifact separate from the production coordinate.
const stagingRuntimeVersion = (version, platform, source, identity) =>
  runtimeVersion(version, platform, platform === 'mac' && identity === undefined ? source : undefined, identity);
function descriptorPlatform(value) {
  const key = value.chunks?.[0]?.installName?.match(/^@aglit-ai\/desktop-runtime-(darwin-x64|linux-arm64|linux-x64)-part-00$/)?.[1];
  if (!key) return value.platform;
  need(value.platform === (key === 'darwin-x64' ? 'mac' : 'linux'), 'NPM_RUNTIME_PLATFORM');
  return key;
}
const descriptorVersion = value => {
  const platform = descriptorPlatform(value);
  const normal = runtimeVersion(value.version,platform,undefined,value.aglitDesktopEnvironment), staged = runtimeVersion(value.version,platform,value.sourceCommit,value.aglitDesktopEnvironment);
  return value.chunks?.[0]?.version === staged + '.part-00' ? staged : normal;
};
const runtimeTag = (platform, channel, identity) => { need(['canary', 'stable'].includes(channel), 'NPM_RUNTIME_CHANNEL'); return 'runtime-' + platformKey(platform) + (environmentName(identity) ? '-environment-' + identity.environment : '') + '-' + (channel === 'stable' ? 'latest' : 'canary'); };
function descriptor(value) {
  need(release.fields(value, descriptorRule), 'NPM_RUNTIME_DESCRIPTOR');
  need(value.kind === 'aglit-cli-desktop-runtime-v4' ? value.platform === 'win' && value.windowsSigningPolicy === 'unsigned-user-accepted' : !Object.hasOwn(value, 'windowsSigningPolicy'), 'NPM_RUNTIME_SIGNING_POLICY');
  environmentName(value.aglitDesktopEnvironment);
  const base = descriptorVersion(value), name = '@aglit-ai/desktop-runtime-' + platformKey(descriptorPlatform(value));
  need(value.chunks.reduce((sum, item) => sum + item.size, 0) === value.archive.size, 'NPM_RUNTIME_ARCHIVE_LENGTH');
  for (const [index, item] of value.chunks.entries()) need(item.version === base + '.part-' + String(index).padStart(2, '0') && item.installName === name + '-part-' + String(index).padStart(2, '0'), 'NPM_RUNTIME_PART_SEQUENCE');
  return value;
}
const windowsStagingCustodyKind = 'aglit-windows-staging-build-custody-v1';
const macStagingCustodyKind = 'aglit-mac-staging-build-custody-v1';
const isStagingBuildCustody = kind => kind === windowsStagingCustodyKind || kind === macStagingCustodyKind;
function runtimeEvidence(value) {
  if (additionalTargets.includes(value?.platform)) {
    need(release.fields(value, schema.$defs.desktopInspection) &&
      value.assets[0].name === 'Aglit.AI-' + value.version + '-' + value.platform.replace('darwin-', 'mac-') + '.zip',
    'NPM_RUNTIME_NATIVE_INSPECTION');
    return Object.freeze(value);
  }
  if (!isStagingBuildCustody(value?.kind)) return release.parseReceipt(value);
  const platform = value.kind === macStagingCustodyKind ? 'mac' : 'win';
  const environment = environmentName(value.aglitDesktopEnvironment);
  need(value.package === 'desktop-app' && value.platform === platform &&
    (environment === 'staging' || platform === 'mac' && environment === undefined), 'NPM_RUNTIME_STAGING_BUILD_CUSTODY');
  if (platform === 'mac' && environment === 'staging' && value.assets?.length === 2) {
    const expected = release.assetNames(value.version, platform, value.package, value.aglitDesktopEnvironment);
    need(release.fields(value, require('./github-package-release.schema.json')) &&
      !Object.hasOwn(value, 'publisher') && !Object.hasOwn(value, 'hostUpdateProtocol') &&
      !Object.hasOwn(value, 'windowsSigningPolicy') && value.assets.every((asset, index) => asset.name === expected[index]),
    'NPM_RUNTIME_STAGING_BUILD_CUSTODY');
  } else {
    release.parseReceipt({...value, kind: 'aglit-github-release-v1'});
  }
  return Object.freeze(value);
}
function qualification(value) {
  need(release.fields(value, qualificationRule), 'NPM_RUNTIME_QUALIFICATION');
  const receipt = runtimeEvidence(value.inspection);
  if (receipt.kind === macStagingCustodyKind && receipt.aglitDesktopEnvironment === undefined)
    need(value.runtimeVersion === stagingRuntimeVersion(receipt.version, 'mac', receipt.sourceCommit), 'NPM_RUNTIME_STAGING_BUILD_CUSTODY');
  need(receipt.package === 'desktop-app' && receipt.platform === value.platform && receipt.sourceCommit === value.sourceCommit && [runtimeVersion(receipt.version, receipt.platform, undefined, receipt.aglitDesktopEnvironment), runtimeVersion(receipt.version, receipt.platform, value.sourceCommit, receipt.aglitDesktopEnvironment)].includes(value.runtimeVersion) && (!receipt.windowsSigningPolicy || receipt.platform === 'win' && receipt.windowsSigningPolicy === 'unsigned-user-accepted'), 'NPM_RUNTIME_NATIVE_INSPECTION');
  environmentName(value.aglitDesktopEnvironment);
  need(JSON.stringify(value.aglitDesktopEnvironment) === JSON.stringify(receipt.aglitDesktopEnvironment), diagnosticCode('INSPECTION_ENVIRONMENT'));
  const zip = receipt.assets.find(item => item.name.endsWith('.zip'));
  need(zip && value.archive.name === 'desktop.zip' && ['size', 'sha256', 'sha512'].every(key => value.archive[key] === zip[key]), 'NPM_RUNTIME_INSPECTED_ARCHIVE');
  need(value.packages.at(-1).version === value.runtimeVersion && new Set(value.packages.map(item => item.version)).size === value.packages.length, 'NPM_RUNTIME_QUALIFIED_PACKAGES');
  for (const [index, item] of value.packages.slice(0, -1).entries()) need(item.version === value.runtimeVersion + '.part-' + String(index).padStart(2, '0'), 'NPM_RUNTIME_QUALIFIED_PARTS');
  return value;
}
module.exports = {additionalTargets, targetFor, descriptorPlatform, descriptor, qualification, diagnosticCode, runtimeEvidence, isStagingBuildCustody, macStagingCustodyKind, windowsStagingCustodyKind, platformKey, runtimeVersion, stagingRuntimeVersion, runtimeTag, descriptorVersion, environmentName};
