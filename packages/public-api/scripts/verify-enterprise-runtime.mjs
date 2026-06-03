import generatedEnterpriseWorkspaces from '../src/worker/generated-enterprise-workspaces.json' with { type: 'json' };
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const execFileAsync = promisify(execFile);

const DEFAULT_SSH_HOST =
  process.env.AGLIT_ENTERPRISE_RUNTIME_SSH_HOST || 'allen@aglit.ai';
const DEFAULT_REMOTE_REPO_ROOT =
  process.env.AGLIT_ENTERPRISE_RUNTIME_REPO_ROOT || '~/Projects/aglit-ai';
const DEFAULT_REMOTE_APP_NODE =
  process.env.AGLIT_ENTERPRISE_RUNTIME_NODE ||
  '/Users/aglit/Applications/Aglit AI.app/Contents/Resources/app.asar.unpacked/dist-electron/runtime/node';
const DEFAULT_REMOTE_APP_BIN =
  process.env.AGLIT_ENTERPRISE_RUNTIME_APP_BIN ||
  '/Users/aglit/Applications/Aglit AI.app/Contents/MacOS/Aglit AI';
const DEFAULT_REMOTE_PACKAGE_RESOURCES =
  process.env.AGLIT_ENTERPRISE_RUNTIME_PACKAGE_RESOURCES ||
  '$HOME/Library/Application Support/Aglit AI/workspaces.json';
const DEFAULT_REMOTE_MANAGED_INDEX_URL =
  process.env.AGLIT_ENTERPRISE_RUNTIME_MANAGED_INDEX_URL ||
  'http://127.0.0.1:49117/workspaces/managed-index';

const repoRoot = path.resolve(new URL('../../..', import.meta.url).pathname);

const parseArgs = () => {
  const args = process.argv.slice(2);
  const parsed = {
    hosts: null,
    optional: process.env.AGLIT_ENTERPRISE_RUNTIME_VERIFY_OPTIONAL === '1',
    sshHost: DEFAULT_SSH_HOST,
    remoteRepoRoot: DEFAULT_REMOTE_REPO_ROOT,
    remoteAppNode: DEFAULT_REMOTE_APP_NODE,
    remoteAppBin: DEFAULT_REMOTE_APP_BIN,
  };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--') {
      continue;
    }
    if (arg === '--optional') {
      parsed.optional = true;
      continue;
    }
    if (arg === '--hosts') {
      parsed.hosts = new Set(
        String(args[index + 1] || '')
          .split(',')
          .map(value => value.trim().toLowerCase())
          .filter(Boolean)
      );
      index += 1;
      continue;
    }
    if (arg.startsWith('--hosts=')) {
      parsed.hosts = new Set(
        arg
          .slice('--hosts='.length)
          .split(',')
          .map(value => value.trim().toLowerCase())
          .filter(Boolean)
      );
      continue;
    }
    if (arg === '--ssh-host') {
      parsed.sshHost = String(args[index + 1] || '').trim() || parsed.sshHost;
      index += 1;
      continue;
    }
    if (arg.startsWith('--ssh-host=')) {
      parsed.sshHost = arg.slice('--ssh-host='.length).trim() || parsed.sshHost;
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }

  return parsed;
};

const shQuote = value => `'${String(value).replace(/'/g, `'\"'\"'`)}'`;

const run = async (command, args, options = {}) => {
  return execFileAsync(command, args, {
    cwd: options.cwd,
    maxBuffer: 20 * 1024 * 1024,
  });
};

const runSsh = async (sshHost, remoteCommand) =>
  run('ssh', [sshHost, remoteCommand]);

const copyToRemote = async (localPath, sshHost, remotePath) =>
  run('scp', [localPath, `${sshHost}:${remotePath}`]);

const isRemoteRuntimeConnectivityError = error => {
  const output = [error?.message, error?.stdout, error?.stderr]
    .map(value => String(value || ''))
    .join('\n');
  return [
    'Could not resolve hostname',
    'nodename nor servname provided',
    'Name or service not known',
    'No route to host',
    'Connection timed out',
    'Operation timed out',
    'Connection refused',
    'Connection closed',
  ].some(fragment => output.includes(fragment));
};

const workspaceEntries = Array.isArray(generatedEnterpriseWorkspaces.workspaces)
  ? generatedEnterpriseWorkspaces.workspaces
  : [];

const workspaceByHost = new Map(
  workspaceEntries.flatMap(entry =>
    Array.isArray(entry.vanitySubdomains)
      ? entry.vanitySubdomains
          .map(host => String(host).trim().toLowerCase())
          .filter(Boolean)
          .map(host => [host, entry])
      : []
  )
);

const normalizePatterns = value =>
  Array.isArray(value)
    ? value.map(entry => String(entry).trim().toLowerCase()).filter(Boolean).sort()
    : [];

const syncPayloadToRemote = async args => {
  const archivePath = path.join(
    os.tmpdir(),
    `aglit-enterprise-runtime-${crypto.randomBytes(8).toString('hex')}.tar.gz`
  );

  await run(
    'tar',
    [
      '-C',
      repoRoot,
      '-czf',
      archivePath,
      'packages/enterprise-workspace/dist/defaults',
      'packages/aglit-workspace/dist',
      'packages/anthropic-aglit-workspace/dist',
      'packages/sdk/dist',
      'scripts/workspaces/ensure-managed-workspaces.mts',
    ],
    { cwd: repoRoot }
  );

  const remoteArchive = `/tmp/${path.basename(archivePath)}`;
  try {
    await copyToRemote(archivePath, args.sshHost, remoteArchive);
  } finally {
    fs.rmSync(archivePath, { force: true });
  }

  await runSsh(
    args.sshHost,
    [
      'set -e',
      `mkdir -p ${args.remoteRepoRoot}`,
      `rm -rf ${args.remoteRepoRoot}/packages/enterprise-workspace/dist/defaults`,
      `rm -rf ${args.remoteRepoRoot}/packages/aglit-workspace/dist`,
      `rm -rf ${args.remoteRepoRoot}/packages/anthropic-aglit-workspace/dist`,
      `rm -rf ${args.remoteRepoRoot}/packages/sdk/dist`,
      `tar -xzf ${remoteArchive} -C ${args.remoteRepoRoot}`,
      `cd ${args.remoteRepoRoot} && ${shQuote(args.remoteAppNode)} --experimental-strip-types scripts/workspaces/ensure-managed-workspaces.mts --json`,
      `pkill -f ${shQuote(args.remoteAppBin)} || true`,
      'sleep 3',
      `open -a "/Users/aglit/Applications/Aglit AI.app"`,
      'sleep 8',
      `pgrep -fl ${shQuote(path.basename(args.remoteAppBin))} | head -n 10`,
    ].join(' && ')
  );
};

const loadRemotePackageResources = async args => {
  const { stdout } = await runSsh(
    args.sshHost,
    `python3 - <<'PY'\nimport os, pathlib\nraw = ${shQuote(DEFAULT_REMOTE_PACKAGE_RESOURCES)}\nresolved = pathlib.Path(os.path.expandvars(raw)).expanduser()\nprint(resolved.read_text())\nPY`
  );
  return JSON.parse(stdout);
};

const loadRemoteManagedIndex = async args => {
  const { stdout } = await runSsh(
    args.sshHost,
    `python3 - <<'PY'\nimport json, urllib.request\nprint(json.dumps(json.load(urllib.request.urlopen(${shQuote(DEFAULT_REMOTE_MANAGED_INDEX_URL)}))))\nPY`
  );
  return JSON.parse(stdout);
};

const findRemoteReference = (packageResources, workspaceId, slug) => {
  const entries = Object.values(packageResources).filter(value => value && typeof value === 'object');
  return entries.find(
    entry =>
      entry.id === workspaceId ||
      (typeof entry.slug === 'string' && entry.slug.trim().toLowerCase() === slug.trim().toLowerCase())
  );
};

const verifyRemoteReference = (host, expected, actual) => {
  if (!actual) {
    throw new Error(`${host}: missing remote package resource reference`);
  }

  const fieldChecks = [
    ['id', expected.workspaceId, actual.id],
    ['slug', expected.slug, actual.slug],
    ['displayName', expected.displayName, actual.displayName],
    ['companyId', expected.companyId, actual.companyId],
    ['companyName', expected.companyName, actual.companyName],
    ['primaryAssistantAgentId', expected.primaryAssistantAgentId, actual.primaryAssistantAgentId],
    ['primaryAssistantName', expected.primaryAssistantName, actual.primaryAssistantName],
  ];

  for (const [field, expectedValue, actualValue] of fieldChecks) {
    if ((expectedValue ?? null) !== (actualValue ?? null)) {
      throw new Error(
        `${host}: remote ${field} mismatch (expected ${JSON.stringify(expectedValue)}, got ${JSON.stringify(actualValue)})`
      );
    }
  }

  const expectedPatterns = normalizePatterns(expected.remoteAccessAllowedEmailPatterns);
  const actualPatterns = normalizePatterns(actual.remoteAccessAllowedEmailPatterns);
  if (JSON.stringify(expectedPatterns) !== JSON.stringify(actualPatterns)) {
    throw new Error(
      `${host}: remote email patterns mismatch (expected ${JSON.stringify(expectedPatterns)}, got ${JSON.stringify(actualPatterns)})`
    );
  }

  const expectedBootstrapResources =
    expected.bootstrapResources && typeof expected.bootstrapResources === 'object'
      ? expected.bootstrapResources
      : null;
  const counts = actual.counts && typeof actual.counts === 'object' ? actual.counts : {};
  if (expectedBootstrapResources) {
    const expectedTaskCount = Array.isArray(expectedBootstrapResources.tasks)
      ? expectedBootstrapResources.tasks.length
      : 0;
    const expectedAgentCount = Array.isArray(expectedBootstrapResources.agents)
      ? expectedBootstrapResources.agents.length
      : 0;
    if (expectedTaskCount > 0 && Number(counts.tasks || 0) < expectedTaskCount) {
      throw new Error(
        `${host}: remote task count too low (expected at least ${expectedTaskCount}, got ${Number(counts.tasks || 0)})`
      );
    }
    if (expectedAgentCount > 0 && Number(counts.agents || 0) < expectedAgentCount) {
      throw new Error(
        `${host}: remote agent count too low (expected at least ${expectedAgentCount}, got ${Number(counts.agents || 0)})`
      );
    }
  }
};

const verifyRemoteManagedResources = (host, expected, managedIndex) => {
  const managed = managedIndex?.managed && typeof managedIndex.managed === 'object'
    ? managedIndex.managed
    : {};
  const managedAgents = Array.isArray(managed.agents) ? managed.agents : [];
  const managedTasks = Array.isArray(managed.tasks) ? managed.tasks : [];
  const actualAgentIds = managedAgents
    .filter(entry => entry?.source?.workspaceId === expected.workspaceId)
    .map(entry => entry.id)
    .sort();
  const actualTaskIds = managedTasks
    .filter(entry => entry?.source?.workspaceId === expected.workspaceId)
    .map(entry => entry.id)
    .sort();
  const bootstrapResources =
    expected.bootstrapResources && typeof expected.bootstrapResources === 'object'
      ? expected.bootstrapResources
      : {};
  const expectedAgentIds = Array.isArray(bootstrapResources.agents)
    ? bootstrapResources.agents.map(entry => entry.id).sort()
    : [];
  const expectedTaskIds = Array.isArray(bootstrapResources.tasks)
    ? bootstrapResources.tasks.map(entry => entry.id).sort()
    : [];

  if (JSON.stringify(actualAgentIds) !== JSON.stringify(expectedAgentIds)) {
    throw new Error(
      `${host}: remote managed agent ids mismatch (expected ${JSON.stringify(expectedAgentIds)}, got ${JSON.stringify(actualAgentIds)})`
    );
  }

  if (JSON.stringify(actualTaskIds) !== JSON.stringify(expectedTaskIds)) {
    throw new Error(
      `${host}: remote managed task ids mismatch (expected ${JSON.stringify(expectedTaskIds)}, got ${JSON.stringify(actualTaskIds)})`
    );
  }
};

const main = async () => {
  const args = parseArgs();
  const selectedHosts = Array.from(
    new Set(
      workspaceEntries
        .flatMap(entry => entry.vanitySubdomains || [])
        .map(value => String(value).trim().toLowerCase())
        .filter(Boolean)
        .filter(value => (args.hosts ? args.hosts.has(value) : true))
    )
  ).sort((left, right) => left.localeCompare(right));

  if (!selectedHosts.length) {
    throw new Error('No vanity hosts selected for enterprise runtime verification.');
  }

  console.log(
    `[verify-enterprise-runtime] syncing canonical workspace defaults to ${args.sshHost}`
  );
  let remotePackageResources;
  let remoteManagedIndex;
  try {
    await syncPayloadToRemote(args);

    console.log('[verify-enterprise-runtime] reading remote package resources');
    remotePackageResources = await loadRemotePackageResources(args);
    console.log('[verify-enterprise-runtime] reading remote managed index');
    remoteManagedIndex = await loadRemoteManagedIndex(args);
  } catch (error) {
    if (args.optional && isRemoteRuntimeConnectivityError(error)) {
      console.warn(
        `[verify-enterprise-runtime] skipped optional runtime verification: ${error instanceof Error ? error.message : String(error)}`
      );
      return;
    }
    throw error;
  }

  for (const host of selectedHosts) {
    const expected = workspaceByHost.get(host);
    if (!expected) {
      throw new Error(`${host}: missing generated enterprise workspace entry`);
    }
    const actual = findRemoteReference(remotePackageResources, expected.workspaceId, expected.slug);
    verifyRemoteReference(host, expected, actual);
    verifyRemoteManagedResources(host, expected, remoteManagedIndex);
    console.log(
      `[verify-enterprise-runtime] ${host}: ok (${expected.primaryAssistantName}, ${expected.primaryAssistantAgentId})`
    );
  }

  console.log(
    `[verify-enterprise-runtime] verified ${selectedHosts.length} runtime workspace records on ${args.sshHost}`
  );
};

main().catch(error => {
  console.error(
    '[verify-enterprise-runtime] FAILED:',
    error instanceof Error ? error.message : String(error)
  );
  process.exit(1);
});
