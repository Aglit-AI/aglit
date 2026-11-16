'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { parseEnv } = require('node:util');
const { kubernetesWorkload } = require('./server-kubernetes.cjs');

function localTestingEnabled() {
  const value = process.env.AGLIT_LOCAL_TESTING;
  if (value === undefined || value === '0' || value === 'false') return false;
  if (value === '1' || value === 'true') return true;
  throw Error('AGLIT_LOCAL_TESTING must be 1, 0, true, or false.');
}

function tool(command, args, input) {
  const result = spawnSync(command, args, { input, encoding: 'utf8', timeout: 240000 });
  if (result.error?.code === 'ENOENT') throw Error('Install ' + command + ' for local Kubernetes testing.');
  if (result.error || result.status !== 0) throw Error(command + ' ' + args[0] + ' failed for local Kubernetes testing.');
  return result.stdout;
}

function privateText(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 131072 ||
        (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077))) {
      throw Error('Expected a regular owner-only configuration file.');
    }
    return fs.readFileSync(fd, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
}

function verifyContext({ kubeconfig, context }) {
  privateText(kubeconfig);
  const view = JSON.parse(tool('kubectl', [
    '--kubeconfig', kubeconfig, '--context', context, 'config', 'view', '--minify', '-o', 'json',
  ]));
  const cluster = view.clusters?.[0]?.cluster;
  if (!cluster?.server) throw Error("The kubeconfig did not select one Kubernetes API.");
  const api = new URL(cluster.server);
  if (view.clusters.length !== 1 || api.protocol !== 'https:' || api.hostname !== '127.0.0.1' ||
      api.username || api.password || api.search || api.hash || api.pathname !== '/' ||
      cluster['proxy-url'] || cluster['insecure-skip-tls-verify']) {
    throw Error('The test cluster must have a direct TLS Kubernetes API at 127.0.0.1.');
  }
}

function createKindCluster(name, images) {
  const dockerSocket = process.env.DOCKER_HOST || tool('docker', [
    'context', 'inspect', '--format', '{{.Endpoints.docker.Host}}',
  ]).trim();
  if (!dockerSocket.startsWith('unix:///') ||
      process.env.KIND_EXPERIMENTAL_PROVIDER && process.env.KIND_EXPERIMENTAL_PROVIDER !== 'docker') {
    throw Error('Local Kubernetes testing needs kind with a local Docker socket.');
  }
  for (const image of images) tool('docker', ['image', 'inspect', image]);
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-kind-')));
  const kubeconfig = path.join(directory, 'kubeconfig');
  const clusters = tool('kind', ['get', 'clusters']).split(/\s+/);
  const options = ['--name', name, '--kubeconfig', kubeconfig];
  if (clusters.includes(name)) tool('kind', ['export', 'kubeconfig', ...options]);
  else tool('kind', ['create', 'cluster', ...options, '--wait', '90s']);
  fs.chmodSync(kubeconfig, 0o600);
  const connection = { kubeconfig, context: 'kind-' + name };
  verifyContext(connection);
  tool('kind', ['load', 'docker-image', ...new Set(images), '--name', name]);
  return connection;
}

async function deployLocalTest(config, { file, authEnv, confirm }) {
  const { deployment: target, runtimeVersion, ...server } = config;
  const origin = new URL(server.publicOrigin);
  if (!server.allowLoopbackHttp || server.port !== 59090 || origin.origin !== server.publicOrigin ||
      origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1' || !origin.port ||
      !Array.isArray(server.authProviders) || server.authProviders.length === 0 ||
      server.builtinAuth || server.billing || server.push || server.loginReporting ||
      server.tailscaleOrigins || server.deviceApiOrigin || server.hostedRelayDeviceIds ||
      (server.deviceTransport && server.deviceTransport !== 'relay') ||
      (server.environment && server.environment !== 'development')) {
    throw Error('Local Kubernetes testing requires test OIDC settings and http://127.0.0.1:<port> with container port 59090.');
  }
  if (!target || target.provider !== 'kubernetes') throw Error('Select a dedicated Kubernetes test environment.');
  const images = [target.image, target.proxyImage];
  if (images.some(image => typeof image !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,199}:[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(image))) {
    throw Error('Set deployment.image and deployment.proxyImage to tagged local images.');
  }
  const auth = parseEnv(authEnv);
  if (server.authProviders.some(provider => !provider || (provider.clientSecretEnv &&
      (!Object.hasOwn(auth, provider.clientSecretEnv) || !auth[provider.clientSecretEnv])))) {
    throw Error('Fill in the test OAuth secrets before deploying.');
  }

  const name = 'aglit-test-' + createHash('sha256').update(file).digest('hex').slice(0, 12);
  let connection;
  if (target.kubeconfig !== undefined || target.context !== undefined) {
    if (typeof target.kubeconfig !== 'string' || !target.kubeconfig ||
        typeof target.context !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,253}$/.test(target.context)) {
      throw Error('Set both deployment.kubeconfig and deployment.context for an existing local cluster.');
    }
    connection = { kubeconfig: path.resolve(path.dirname(file), target.kubeconfig), context: target.context };
    verifyContext(connection);
  }
  process.stdout.write(JSON.stringify({
    provider: 'local-kubernetes', cluster: connection?.context ?? name, namespace: name,
    createKindClusterIfMissing: !connection, images, origin: server.publicOrigin,
    changes: ['Apply test namespace, configuration, and workload', 'Wait for readiness'],
  }, null, 2) + '\n');
  if (!(await confirm())) return;

  connection ??= createKindCluster(name, images);
  const base = ['--kubeconfig', connection.kubeconfig, '--context', connection.context, '--namespace', name];
  const apply = ['apply', '--server-side', '--field-manager=aglit-local-testing', '-f', '-'];
  const configMap = 'aglit-server', authSecret = 'aglit-auth';
  const workload = kubernetesWorkload({
    namespace: name, image: images[0], proxyImage: images[1], configMap, authSecret,
    accessMode: 'ReadWriteOnce', storage: '1Gi', localTesting: true,
  }, { settings: server, authEnv });
  tool('kubectl', [...base, ...apply], JSON.stringify({ apiVersion: 'v1', kind: 'Namespace', metadata: { name } }));
  const input = JSON.stringify(workload);
  tool('kubectl', [...base, ...apply, '--dry-run=server'], input);
  tool('kubectl', [...base, ...apply], input);
  tool('kubectl', [...base, 'rollout', 'status', 'deployment/aglit', '--timeout=180s']);
  const forward = ['kubectl', ...base, 'port-forward', '--address', '127.0.0.1', 'service/aglit', origin.port + ':80'];
  process.stdout.write('Open ' + origin.origin + ' after running:\n' +
    forward.map(value => "'" + value.replaceAll("'", "'\\''") + "'").join(' ') + '\n');
}

module.exports = { deployLocalTest, localTestingEnabled, privateText };
