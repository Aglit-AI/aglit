'use strict';
const contract = require('./npm-runtime-contract.cjs');
const need = (value, message) => { if (!value) throw Error(message); };
const registry = 'https://registry.npmjs.org/';
async function manifest(selector) {
  need(typeof selector === 'string' && /^[a-zA-Z0-9.-]{1,180}$/.test(selector), 'NPM_RUNTIME_SELECTOR');
  const response = await fetch(registry + '@aglit-ai%2fcli/' + encodeURIComponent(selector), {redirect: 'error', signal: AbortSignal.timeout(30000)});
  if (response.status === 404) return null;
  need(response.ok && response.body, 'NPM_RUNTIME_REGISTRY_UNAVAILABLE');
  let size = 0; const chunks = [];
  for await (const chunk of response.body) { size += chunk.length; need(size <= 2 * 1024 ** 2, 'NPM_RUNTIME_METADATA_SIZE'); chunks.push(chunk); }
  const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  need(value.name === '@aglit-ai/cli' && value._npmUser?.name === 'aglit-ai-dev' && value._npmUser?.email === 'developers@aglit.ai' && /^sha512-[A-Za-z0-9+/]{86}==$/.test(value.dist?.integrity), 'NPM_RUNTIME_COMPANY_PUBLISHER');
  if (/^\d+\./.test(selector)) need(value.version === selector, 'NPM_RUNTIME_SELECTED_VERSION');
  const url = new URL(value.dist.tarball);
  need(url.protocol === 'https:' && url.hostname === 'registry.npmjs.org' && !url.username && !url.password && !url.port, 'NPM_RUNTIME_PUBLIC_TARBALL');
  return value;
}
async function qualifiedVersion(platform, selector) {
  const selected = await manifest(selector);
  need(selected, 'NPM_RUNTIME_CHANNEL_UNAVAILABLE');
  const attestation = await manifest(selected.version + '.qualification');
  need(attestation, 'NPM_RUNTIME_QUALIFICATION_UNAVAILABLE');
  need(attestation.os?.length === 1 && attestation.os[0] === (platform === 'mac' ? 'darwin' : 'win32') && attestation.cpu?.length === 1 && attestation.cpu[0] === (platform === 'mac' ? 'arm64' : 'x64'), 'NPM_RUNTIME_QUALIFICATION_PLATFORM');
  const proof = contract.qualification(attestation.aglitRuntimeQualification);
  need(proof.platform === platform && proof.runtimeVersion === selected.version && proof.packages.at(-1).integrity === selected.dist.integrity, 'NPM_RUNTIME_QUALIFICATION_DIFFERS');
  const name = '@aglit-ai/desktop-runtime-' + contract.platformKey(platform);
  need(selected.os?.length === 1 && selected.os[0] === (platform === 'mac' ? 'darwin' : 'win32') && selected.cpu?.length === 1 && selected.cpu[0] === (platform === 'mac' ? 'arm64' : 'x64') && selected.dependencies && Object.keys(selected.dependencies).length === proof.packages.length - 1, 'NPM_RUNTIME_PLATFORM_GRAPH');
  const parts = await Promise.allSettled(proof.packages.slice(0, -1).map(item => manifest(item.version)));
  for (const [index, result] of parts.entries()) {
    need(result.status === 'fulfilled' && result.value && result.value.version === proof.packages[index].version && result.value.dist.integrity === proof.packages[index].integrity && !Object.keys(result.value.dependencies || {}).length, 'NPM_RUNTIME_PART_UNAVAILABLE');
    need(result.value.os?.length === 1 && result.value.os[0] === selected.os[0] && result.value.cpu?.length === 1 && result.value.cpu[0] === selected.cpu[0], 'NPM_RUNTIME_PART_PLATFORM');
    need(selected.dependencies[name + '-part-' + String(index).padStart(2, '0')] === 'npm:@aglit-ai/cli@' + result.value.version, 'NPM_RUNTIME_PART_ALIAS');
  }
  return {platform, version: proof.inspection.version, sourceCommit: proof.sourceCommit, runtimeVersion: selected.version, archiveSha256: proof.archive.sha256, qualificationIntegrity: attestation.dist.integrity};
}
async function ready(platform, channel) { return {...await qualifiedVersion(platform, contract.runtimeTag(platform, channel)), channel}; }
async function publishedInspection(platform, channel) {
  const selected = await ready(platform, channel);
  const attestation = await manifest(selected.runtimeVersion + '.qualification');
  need(attestation?.dist.integrity === selected.qualificationIntegrity, 'NPM_RUNTIME_QUALIFICATION_CHANGED');
  const proof = contract.qualification(attestation.aglitRuntimeQualification);
  need(proof.platform === platform && proof.sourceCommit === selected.sourceCommit && proof.runtimeVersion === selected.runtimeVersion, 'NPM_RUNTIME_INSPECTION_DIFFERS');
  return proof.inspection;
}
async function assertLatestReady() {
  const results = await Promise.allSettled(['mac', 'win'].map(platform => ready(platform, 'stable')));
  for (const result of results) need(result.status === 'fulfilled', 'RELEASE_RUNTIME_LATEST_NOT_QUALIFIED');
  return results.map(result => result.value);
}
module.exports = {manifest, qualifiedVersion, ready, publishedInspection, assertLatestReady};
