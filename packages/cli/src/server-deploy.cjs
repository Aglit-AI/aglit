'use strict';

const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { kubernetesWorkload } = require('./server-kubernetes.cjs');

const kubeProviders = new Set(['kubernetes', 'aws', 'gcp', 'azure']);
const resourceName = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const imageDigest = /^[A-Za-z0-9._:/-]+@sha256:[a-f0-9]{64}$/;

function requireValue(value, pattern, field) {
  if (typeof value !== 'string' || !pattern.test(value)) throw Error('Invalid or missing deployment.' + field + '.');
  return value;
}

function kubectl(args, input) {
  const out = spawnSync('kubectl', args, { input, encoding: 'utf8', timeout: 240000 });
  if (out.error?.code === 'ENOENT') throw Error('Install kubectl and configure access to the selected cluster.');
  if (out.error || out.status !== 0) {
    const action = args.includes('rollout') ? 'rollout' : 'apply';
    throw Error('kubectl ' + action + ' failed. Inspect the selected context and namespace with kubectl.');
  }
}

async function serverDeployment(target, { confirm, directory, serverConfig }) {
  if (!target || typeof target !== 'object' || Array.isArray(target)) throw Error('Set deployment.provider in server.json.');
  if (!kubeProviders.has(target.provider)) throw Error('deployment.provider must be aws, gcp, azure, or kubernetes.');
  const namespace = requireValue(target.namespace, resourceName, 'namespace');
  const context = requireValue(target.context, /^[A-Za-z0-9][A-Za-z0-9_.:/@-]{0,253}$/, 'context');
  for (const key of ['storageClassName', 'configMap', 'authSecret'])
    requireValue(target[key], /^[a-z0-9][a-z0-9.-]{0,252}$/, key);
  for (const key of ['image', 'proxyImage']) requireValue(target[key], imageDigest, key);
  if (target.storage !== undefined) requireValue(target.storage, /^[1-9]\d{0,3}Gi$/, 'storage');
  if (target.accessMode !== undefined && !['ReadWriteOnce', 'ReadWriteOncePod'].includes(target.accessMode))
    throw Error('deployment.accessMode must be ReadWriteOnce or ReadWriteOncePod.');
  const kubeArgs = ['--context', context, '--namespace', namespace];
  if (target.kubeconfig !== undefined) {
    if (typeof target.kubeconfig !== 'string' || !target.kubeconfig.trim()) throw Error('Invalid deployment.kubeconfig.');
    kubeArgs.push('--kubeconfig', path.resolve(directory, target.kubeconfig));
  }
  if (serverConfig) {
    const origin = new URL(serverConfig.settings.publicOrigin);
    if (origin.protocol !== 'https:' || origin.origin !== serverConfig.settings.publicOrigin ||
        serverConfig.settings.port !== 59090) {
      throw Error('Kubernetes needs a canonical HTTPS origin and server port 59090.');
    }
  }
  process.stdout.write(JSON.stringify({
    provider: target.provider, context, namespace, image: target.image,
    ...(serverConfig && { configMap: target.configMap, authSecret: target.authSecret }),
    upgrade: 'single replica; clients reconnect during replacement',
  }) + '\n');
  if (!(await confirm())) return;
  const workload = JSON.stringify(kubernetesWorkload(target, serverConfig));
  // Admission must succeed before we change the existing workload.
  const apply = ['apply', '--server-side', '--field-manager=aglit-server', '-f', '-'];
  kubectl([...kubeArgs, ...apply, '--dry-run=server'], workload);
  kubectl([...kubeArgs, ...apply], workload);
  kubectl([...kubeArgs, 'rollout', 'status', 'deployment/aglit', '--timeout=180s']);
  process.stdout.write('Aglit deployment is ready.\n');
}

module.exports = { serverDeployment };
