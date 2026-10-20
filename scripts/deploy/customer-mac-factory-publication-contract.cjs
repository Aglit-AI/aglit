'use strict';
// Shared publisher/Worker contract: no filesystem, credentials or native I/O.
const schema = require('./customer-mac-factory-publication.schema.json');
const PART_BYTES = schema.properties.partBytes.const;
const PREFIX = 'desktop/customer-factories/mac';
function accepts(value, rule) {
  if (Object.hasOwn(rule, 'const')) return value === rule.const;
  if (rule.type === 'string') return typeof value === 'string' && new RegExp(rule.pattern).test(value);
  if (rule.type === 'integer') return Number.isSafeInteger(value) && value >= rule.minimum && value <= rule.maximum;
  if (rule.type === 'array') return Array.isArray(value) && value.length >= rule.minItems &&
    value.length <= rule.maxItems && value.every(item => accepts(item, rule.items));
  if (rule.type === 'object') return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    rule.required.every(key => Object.hasOwn(value, key)) &&
    Object.keys(value).every(key => Object.hasOwn(rule.properties, key) && accepts(value[key], rule.properties[key]));
  return false;
}
function parsePublication(value, archiveSha256) {
  if (!accepts(value, schema) || value.archiveSha256 !== archiveSha256 ||
      value.parts.length !== Math.ceil(value.archiveBytes / PART_BYTES) ||
      value.parts.some((part, index) => part.bytes !== Math.min(PART_BYTES, value.archiveBytes - index * PART_BYTES))) {
    throw new Error('Qualified customer factory publication required');
  }
  return Object.freeze({ ...value, parts: Object.freeze(value.parts.map(part => Object.freeze({ ...part }))) });
}
function publicationPrefix(archiveSha256) {
  if (typeof archiveSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(archiveSha256)) throw new Error('Invalid factory digest');
  return `${PREFIX}/${archiveSha256}`;
}
function partKey(archiveSha256, index) {
  if (!Number.isSafeInteger(index) || index < 0 || index >= 512) throw new Error('Invalid factory part');
  return `${publicationPrefix(archiveSha256)}/parts/${String(index).padStart(6, '0')}`;
}
const FACTORY_REPO = 'Aglit-AI/host-app-release';
function factoryTag(archiveSha256) {
  publicationPrefix(archiveSha256);
  return `factory-mac-${archiveSha256}`;
}
function factoryAssetName(archiveSha256, index) {
  factoryTag(archiveSha256);
  if (index === undefined) return 'factory-manifest.json';
  partKey(archiveSha256, index);
  return `factory-${String(index).padStart(6, '0')}.part`;
}
function factoryAssetUrl(archiveSha256, index) {
  return `https://github.com/${FACTORY_REPO}/releases/download/${factoryTag(archiveSha256)}/${factoryAssetName(archiveSha256, index)}`;
}
module.exports = { PART_BYTES, parsePublication, publicationPrefix, partKey, FACTORY_REPO, factoryTag, factoryAssetName, factoryAssetUrl };
