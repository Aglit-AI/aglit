'use strict';

// Public topology only. Device trust, credentials and release state are owned
// by the deployment adapter and must never become operator-facing switches.
function normalizeDeployment(value) {
  function closed(object, keys, label) {
    if (!object || typeof object !== 'object' || Array.isArray(object) ||
        Object.keys(object).some(key => !keys.includes(key))) throw Error('Invalid ' + label + ' fields.');
  }
  function origin(value, label) {
    if (typeof value !== 'string') throw Error(label + ' must be an HTTPS origin.');
    let url;
    try { url = new URL(value); } catch { throw Error(label + ' must be an HTTPS origin.'); }
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
        url.pathname !== '/' || !url.hostname || url.hostname.length > 253 || url.hostname === 'localhost' ||
        url.hostname.endsWith('.localhost') || !url.hostname.includes('.') || /^[0-9.]+$/.test(url.hostname) ||
        url.hostname.split('.').some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
        url.port === '0')
      throw Error(label + ' must be an HTTPS DNS origin without credentials or a path.');
    return url.origin;
  }
  function host(value) {
    if (typeof value !== 'string' || value.length > 512) throw Error('Invalid deployment host.');
    const endpoint = origin(value.includes('://') ? value : 'https://' + value, 'Deployment host');
    const url = new URL(endpoint);
    return { endpoint, transport: /^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(url.hostname) ? 'tailscale' : 'https' };
  }
  closed(value, ['version', 'origin', 'hosts', 'storage'], 'deployment');
  if (value.version !== 1 || !Array.isArray(value.hosts) || !value.hosts.length || value.hosts.length > 8)
    throw Error('Deployment version 1 requires between one and eight hosts.');
  const hosts = value.hosts.map(host);
  if (new Set(hosts.map(item => item.endpoint)).size !== hosts.length) throw Error('Duplicate deployment host.');
  if (value.storage === undefined && hosts.length > 1)
    throw Error('Select a storage host explicitly so reordering hosts cannot move the database.');
  const storage = value.storage === undefined ? hosts[0].endpoint : host(value.storage).endpoint;
  if (!hosts.some(item => item.endpoint === storage)) throw Error('The storage host must be in hosts.');
  return { version: 1, origin: origin(value.origin, 'Public origin'), hosts, storage };
}

function deploymentPlan(value) {
  const topology = normalizeDeployment(value);
  return {
    version: 1, origin: topology.origin, hosts: topology.hosts,
    storage: { host: topology.storage, runtime: 'open-orange' },
    proxy: { host: topology.storage, rollout: 'blue-green' },
    status: 'topology-preview', applySupported: false,
    requirements: [
      'Resolve each endpoint to its authenticated original device before provisioning.',
      'Provision private engine credentials and installation identity internally.',
      'Admit a new API slot only after shared-storage and authenticated readiness checks.',
      'Drain the previous slot without replaying mutations; retain it for rollback.',
    ],
  };
}

module.exports = { normalizeDeployment, deploymentPlan };
