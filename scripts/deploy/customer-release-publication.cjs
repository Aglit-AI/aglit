'use strict';
// Pure publisher commit contract. An uploaded installer/manifest alone is not publication.
const schema = require('./customer-release-publication.schema.json');

function valid(value, rule = schema) {
  if (rule.$ref) return valid(value, schema.$defs[rule.$ref.split('/').pop()]);
  if (Object.hasOwn(rule, 'const') && value !== rule.const || rule.enum && !rule.enum.includes(value)) return false;
  switch (rule.type) {
    case 'string': return typeof value === 'string' && (!rule.pattern || new RegExp(rule.pattern).test(value)) &&
      (rule.minLength === undefined || value.length >= rule.minLength) && (rule.maxLength === undefined || value.length <= rule.maxLength);
    case 'integer': return Number.isSafeInteger(value) && value >= rule.minimum && value <= rule.maximum;
    case 'array': return Array.isArray(value) && value.length >= rule.minItems && value.length <= rule.maxItems && value.every(item => valid(item, rule.items));
    case 'object': return value !== null && typeof value === 'object' && !Array.isArray(value) &&
      rule.required.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => Object.hasOwn(rule.properties, key) && valid(value[key], rule.properties[key]));
    default: return Object.hasOwn(rule, 'const');
  }
}

function parsePublication(value) {
  if (!valid(value)) throw Error('Closed customer publication record required');
  const { platform, versionString: version, metadata } = value;
  const windows = platform === 'win';
  const stem = `Aglit.Customer-${version}-${windows ? 'windows-x64' : 'mac-arm64'}`;
  const installer = stem + (windows ? '.exe' : '.dmg');
  const manifest = windows ? 'customer-installer-windows.json' : 'customer-installer.json';
  const names = windows ? [installer, manifest] : [installer, stem + '.zip', stem + '.zip.blockmap', 'latest-mac.yml', manifest, 'SHA256SUMS'];
  const assets = new Map(metadata.assets.map(asset => [asset.name, asset]));
  const managed = assets.get(windows ? installer : stem + '.zip');
  const primary = assets.get(installer);
  if (metadata.tagName !== 'v' + version || metadata.assetName !== installer || metadata.manifestName !== manifest ||
      assets.size !== names.length || metadata.assets.length !== names.length || names.some(name => !assets.has(name)) ||
      primary.contentType !== (windows ? 'application/vnd.microsoft.portable-executable' : 'application/x-apple-diskimage') ||
      assets.get(manifest).contentType !== 'application/json' ||
      !managed || metadata.managedUpdateAsset.name !== managed.name || metadata.managedUpdateAsset.size !== managed.size || metadata.managedUpdateAsset.contentType !== managed.contentType) {
    throw Error('Customer publication source/version asset binding rejected');
  }
  for (const asset of metadata.assets) Object.freeze(asset);
  Object.freeze(metadata.assets);
  Object.freeze(metadata.managedUpdateAsset);
  Object.freeze(metadata);
  Object.freeze(value);
  return value;
}

function createPublication({ platform, sourceCommit, versionString, manifestSha256, metadata }) {
  // Own the snapshot; callers cannot change the eventual version record through latest metadata.
  return parsePublication(JSON.parse(JSON.stringify({ kind: 'aglit-customer-release-publication-v1', version: 1,
    platform, sourceCommit, versionString, manifestSha256, metadata })));
}

module.exports = { parsePublication, createPublication };
