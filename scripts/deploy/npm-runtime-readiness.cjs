'use strict';
const contract = require('./npm-runtime-contract.cjs');
const qualificationUnavailable = contract.diagnosticCode('QUALIFICATION_UNAVAILABLE');
const need = (value, message) => { if (!value) throw Object.assign(Error(message), {code:message}); };
const registry = 'https://registry.npmjs.org/';
// Registry transport can fail briefly while a qualified immutable release remains valid.
async function request(url, options = {}) {
  const target = new URL(url);
  need(target.protocol === 'https:' && target.hostname === 'registry.npmjs.org' && !target.port && !target.username && !target.password, 'NPM_RUNTIME_REGISTRY_URL');
  const signal = options.signal;
  for (let attempt = 0; attempt < 3; attempt++) {
    signal?.throwIfAborted();
    let response;
    const timeout = AbortSignal.timeout(30000);
    try { response = await fetch(url, {...options, redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout}); }
    catch (error) {
      signal?.throwIfAborted();
      if (!(error instanceof TypeError || ['TimeoutError', 'AbortError'].includes(error?.name))) throw error;
      if (attempt === 2) throw Object.assign(Error('NPM_RUNTIME_REGISTRY_UNAVAILABLE'), {code:'NPM_RUNTIME_REGISTRY_UNAVAILABLE'});
    }
    if (response && response.status !== 429 && response.status < 500) return response;
    if (response) { try { await response.body?.cancel(); } catch {} }
    if (attempt === 2) throw Object.assign(Error('NPM_RUNTIME_REGISTRY_UNAVAILABLE'), {code:'NPM_RUNTIME_REGISTRY_UNAVAILABLE'});
    await require('node:timers/promises').setTimeout(1000 * (attempt + 1), undefined, {signal});
  }
}
async function manifest(selector, signal) {
  need(typeof selector === 'string' && /^[a-zA-Z0-9.-]{1,180}$/.test(selector), 'NPM_RUNTIME_SELECTOR');
  let chunks;
  for (let attempt = 0; ; attempt++) {
    const response = await request(registry + '@aglit-ai%2fcli/' + encodeURIComponent(selector) + '?readback=' + Date.now(), {signal});
    if (response.status === 404) return null;
    need(response.ok && response.body, 'NPM_RUNTIME_REGISTRY_UNAVAILABLE');
    let size = 0; chunks = [];
    // The request deadline also covers the body, and request() has returned by
    // then. A reply that stalls midway is read again like a failed connection.
    try {
      for await (const chunk of response.body) { size += chunk.length; need(size <= 2 * 1024 ** 2, 'NPM_RUNTIME_METADATA_SIZE'); chunks.push(chunk); }
      break;
    } catch (error) {
      signal?.throwIfAborted();
      if (!(error instanceof TypeError || ['TimeoutError', 'AbortError'].includes(error?.name))) throw error;
      if (attempt === 2) throw Object.assign(Error('NPM_RUNTIME_REGISTRY_UNAVAILABLE'), {code:'NPM_RUNTIME_REGISTRY_UNAVAILABLE'});
    }
  }
  const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  need(value.name === '@aglit-ai/cli' && value._npmUser?.name === 'aglit-ai-dev' && value._npmUser?.email === 'developers@aglit.ai' && /^sha512-[A-Za-z0-9+/]{86}==$/.test(value.dist?.integrity), 'NPM_RUNTIME_COMPANY_PUBLISHER');
  if (/^\d+\./.test(selector)) need(value.version === selector, 'NPM_RUNTIME_SELECTED_VERSION');
  const url = new URL(value.dist.tarball);
  need(url.protocol === 'https:' && url.hostname === 'registry.npmjs.org' && !url.username && !url.password && !url.port, 'NPM_RUNTIME_PUBLIC_TARBALL');
  return value;
}
async function archiveAvailable(manifest, signal) {
  // npm can expose immutable metadata before the actual tarball is downloadable.
  const response = await request(manifest.dist.tarball, {headers: {Range: 'bytes=0-0'}, signal});
  try {
    if (response.status === 404) return false;
    need(response.status === 200 || response.status === 206, 'NPM_RUNTIME_REGISTRY_UNAVAILABLE');
    return true;
  } finally {
    await response.body?.cancel();
  }
}
async function qualifiedVersion(platform, selector, {requireArchives = false} = {}) {
  const target = contract.targetFor(platform);
  const selected = await manifest(selector);
  need(selected, 'NPM_RUNTIME_CHANNEL_UNAVAILABLE');
  const attestation = await manifest(selected.version + '.qualification');
  need(attestation, qualificationUnavailable);
  need(attestation.os?.length === 1 && attestation.os[0] === target.os && attestation.cpu?.length === 1 && attestation.cpu[0] === target.cpu, contract.diagnosticCode('QUALIFICATION_PLATFORM'));
  const proof = contract.qualification(attestation.aglitRuntimeQualification);
  need(proof.platform === platform && proof.runtimeVersion === selected.version && proof.packages.at(-1).integrity === selected.dist.integrity, 'NPM_RUNTIME_QUALIFICATION_DIFFERS');
  need(contract.environmentName(selected.aglitDesktopEnvironment) === contract.environmentName(proof.aglitDesktopEnvironment), contract.diagnosticCode('QUALIFICATION_ENVIRONMENT'));
  const name = '@aglit-ai/desktop-runtime-' + contract.platformKey(platform);
  need(selected.os?.length === 1 && selected.os[0] === target.os && selected.cpu?.length === 1 && selected.cpu[0] === target.cpu && selected.dependencies && Object.keys(selected.dependencies).length === proof.packages.length - 1, 'NPM_RUNTIME_PLATFORM_GRAPH');
  const parts = await Promise.allSettled(proof.packages.slice(0, -1).map(item => manifest(item.version)));
  for (const [index, result] of parts.entries()) {
    if (contract.isStagingBuildCustody(proof.inspection.kind) && result.status === 'fulfilled' && result.value === null)
      need(false, qualificationUnavailable);
    need(result.status === 'fulfilled' && result.value && result.value.version === proof.packages[index].version && result.value.dist.integrity === proof.packages[index].integrity && !Object.keys(result.value.dependencies || {}).length, 'NPM_RUNTIME_PART_UNAVAILABLE');
    need(result.value.os?.length === 1 && result.value.os[0] === selected.os[0] && result.value.cpu?.length === 1 && result.value.cpu[0] === selected.cpu[0], 'NPM_RUNTIME_PART_PLATFORM');
    need(selected.dependencies[name + '-part-' + String(index).padStart(2, '0')] === 'npm:@aglit-ai/cli@' + result.value.version, 'NPM_RUNTIME_PART_ALIAS');
  }
  if (contract.additionalTargets.includes(platform)) {
    // The app reads the descriptor inside the package. Verify those bytes
    // against the public qualification before exposing the CLI tag.
    const {packageFile, archiveParts} = require('../../packages/cli/src/runtime-download.cjs');
    const descriptor = contract.descriptor(JSON.parse(await packageFile(selected, 'runtime/desktop-runtime.json', 65536)));
    need(contract.descriptorPlatform(descriptor) === platform && contract.descriptorVersion(descriptor) === selected.version &&
      descriptor.sourceCommit === proof.sourceCommit && !descriptor.aglitDesktopEnvironment &&
      descriptor.chunks.length === parts.length &&
      ['name', 'size', 'sha256', 'sha512'].every(key => descriptor.archive[key] === proof.archive[key]),
    'NPM_RUNTIME_QUALIFICATION_DIFFERS');
    if (requireArchives) {
      // Stream each verified part once. Do not retain a second runtime on disk.
      for await (const _part of archiveParts({descriptor, parts: parts.map(result => result.value)})) {}
    }
  }
  if (requireArchives) {
    const availability = await Promise.all([selected, attestation, ...parts.map(result => result.value)].map(value => archiveAvailable(value)));
    need(availability.every(Boolean), qualificationUnavailable);
  }
  return {platform, ...(proof.aglitDesktopEnvironment ? {aglitDesktopEnvironment:proof.aglitDesktopEnvironment} : {}), version: proof.inspection.version, sourceCommit: proof.sourceCommit, runtimeVersion: selected.version, archiveSha256: proof.archive.sha256, qualificationIntegrity: attestation.dist.integrity,
    ...(contract.isStagingBuildCustody(proof.inspection.kind) ? {stagingBuildCustody: true} : {})};
}
async function ready(platform, channel, identity) {
  const value = await qualifiedVersion(platform, contract.runtimeTag(platform, channel, identity), {requireArchives: contract.additionalTargets.includes(platform)});
  need(!value.stagingBuildCustody, 'NPM_RUNTIME_STAGING_BUILD_CUSTODY');
  need(contract.environmentName(value.aglitDesktopEnvironment) === contract.environmentName(identity), 'NPM_RUNTIME_CHANNEL_ENVIRONMENT');
  need(!/\.staging\.[a-f0-9]{12}$/.test(value.runtimeVersion), contract.diagnosticCode('PRODUCTION_DISTRIBUTION_REQUIRED'));
  return {...value,channel};
}
async function publishedInspection(platform, channel) {
  const selected = await ready(platform, channel);
  const attestation = await manifest(selected.runtimeVersion + '.qualification');
  need(attestation?.dist.integrity === selected.qualificationIntegrity, 'NPM_RUNTIME_QUALIFICATION_CHANGED');
  const proof = contract.qualification(attestation.aglitRuntimeQualification);
  need(proof.platform === platform && proof.sourceCommit === selected.sourceCommit && proof.runtimeVersion === selected.runtimeVersion, 'NPM_RUNTIME_INSPECTION_DIFFERS');
  return proof.inspection;
}
async function assertLatestReady(platforms = ['mac', 'win']) {
  need(Array.isArray(platforms) && platforms.length > 0 && platforms.length <= 2 && new Set(platforms).size === platforms.length && platforms.every(platform => ['mac', 'win'].includes(platform) || platforms.length === 1 && contract.additionalTargets.includes(platform)), 'NPM_RUNTIME_REQUIRED_PLATFORMS');
  const results = await Promise.allSettled(platforms.map(platform => ready(platform, 'stable')));
  const failures = results.flatMap((result, index) => result.status === 'fulfilled' ? [] : [{
    platform: platforms[index],
    reason: /^NPM_RUNTIME_[A-Z_]+$/.test(result.reason?.code || result.reason?.message || '') ? (result.reason.code || result.reason.message) : 'NPM_RUNTIME_UNAVAILABLE',
  }]);
  if (failures.length) throw Object.assign(Error('RELEASE_RUNTIME_LATEST_NOT_QUALIFIED'), {code:'RELEASE_RUNTIME_LATEST_NOT_QUALIFIED', runtimeFailures:failures});
  return results.map(result => result.value);
}
// Dependency waits belong to the command; the Pipeline remains a command runner.
async function waitForReady(read, {timeoutMs = 0, intervalMs = 15000, onWaiting} = {}) {
  need(typeof read === 'function' && Number.isSafeInteger(timeoutMs) && timeoutMs >= 0 && timeoutMs <= 3600000 &&
    Number.isSafeInteger(intervalMs) && intervalMs > 0 && intervalMs <= 60000 &&
    (onWaiting === undefined || typeof onWaiting === 'function'), 'NPM_RUNTIME_WAIT_OPTIONS');
  const deadline = Date.now() + timeoutMs; let reported = false;
  while (true) {
    try { return await read(); }
    catch (error) {
      const missing = error?.code === 'RELEASE_RUNTIME_LATEST_NOT_QUALIFIED' &&
        Array.isArray(error.runtimeFailures) && error.runtimeFailures.length > 0 &&
        error.runtimeFailures.every(failure => ['NPM_RUNTIME_CHANNEL_UNAVAILABLE', qualificationUnavailable].includes(failure.reason));
      if (!missing || Date.now() >= deadline) throw error;
      if (!reported) { onWaiting?.(error.runtimeFailures); reported = true; }
      await new Promise(resolve => setTimeout(resolve, Math.min(intervalMs, Math.max(1, deadline - Date.now()))));
    }
  }
}
module.exports = {request, manifest, archiveAvailable, qualifiedVersion, ready, publishedInspection, assertLatestReady, waitForReady};
