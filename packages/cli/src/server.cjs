'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { parseArgs } = require('node:util');
const { createInterface } = require('node:readline/promises');
const { deployLocalTest, localTestingEnabled, privateText } = require('./server-local-testing.cjs');
const { initialize, readProfile, interactive, missingTarget } = require('./server-env.cjs');
const { serverDeployment } = require('./server-deploy.cjs');

const help = 'aglit server init|validate|check|start|deploy [ENV] [--config FILE]\n'
  + '  init                 Create or edit the selected environment\n'
  + '  validate             Validate the selected environment without applying changes\n'
  + '  check [--probe-auth] Check runtime settings and optionally probe OIDC discovery\n'
  + '  start                Run the self-hosted server on this computer\n'
  + '  deploy [--apply]     Preview the deployment, then ask to proceed\n';
const runtimeOptions = ['state-dir', 'secrets-file', 'license', 'runtime-bin'];

function writeNew(file, contents) {
  fs.writeFileSync(file, contents, { mode: 0o600, flag: 'wx' });
}

function init(configFile) {
  const directory = path.dirname(configFile);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const secretFile = path.join(directory, 'auth.env');
  const seed = {
    publicOrigin: 'http://localhost:59090',
    port: 59090,
    allowLoopbackHttp: true,
    allowedLoginDomains: ['example.com'],
    authProviders: [{
      id: 'work', type: 'oidc', displayName: 'Work account',
      issuer: 'https://sso.example.com', clientId: 'replace-with-client-id',
      clientSecretEnv: 'AUTH_WORK_CLIENT_SECRET',
    }],
  };
  if (fs.existsSync(configFile)) throw Error('Server configuration already exists.');
  try {
    writeNew(secretFile, 'AUTH_WORK_CLIENT_SECRET=\n');
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  writeNew(configFile, JSON.stringify(seed, null, 2) + '\n');
  process.stdout.write('Edit ' + configFile + ' and ' + secretFile + '.\n'
    + 'Register the callback at <publicOrigin>/auth/providers/work/callback.\n'
    + 'Run aglit server check, then aglit server start.\n');
}

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'inherit' });
    const interrupt = () => child.kill('SIGINT');
    const terminate = () => child.kill('SIGTERM');
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', terminate);
    child.once('error', error => reject(error.code === 'ENOENT'
      ? Error('Executable not found: ' + command) : error));
    child.once('close', (code, signal) => {
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', terminate);
      resolve(code ?? (signal === 'SIGINT' ? 130 : 1));
    });
  });
}

async function runLocal(action, file, config, values, authEnv) {
  if (process.platform === 'win32') throw Error('The self-hosted server requires Unix; deploy can run from Windows.');
  if (Number(process.versions.node.split('.')[0]) < 24 && !values['runtime-bin'])
    throw Error('Install Node 24 or newer, or pass an installed aglit-server with --runtime-bin.');
  const { deployment, runtimeVersion, ...serverConfig } = config;
  const directory = path.dirname(file);
  const secretFile = path.resolve(values['secrets-file'] || path.join(directory, 'auth.env'));
  const state = path.resolve(values['state-dir'] || path.join(directory, 'state'));
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-server-')));
  try {
    // The runtime receives only its documented settings. It reads its secret file directly.
    const runtimeConfig = path.join(temp, 'server.json');
    writeNew(runtimeConfig, JSON.stringify(serverConfig));
    const args = [action, '--config', runtimeConfig, '--state-dir', state];
    if (authEnv !== undefined && !values['secrets-file']) {
      const privateSecrets = path.join(temp, 'auth.env');
      writeNew(privateSecrets, authEnv);
      args.push('--secrets-file', privateSecrets);
    } else if (values['secrets-file'] || fs.existsSync(secretFile)) {
      args.push('--secrets-file', secretFile);
    }
    if (values.license) args.push('--license', path.resolve(values.license));
    if (values['probe-auth']) args.push('--probe-auth');
    if (values['runtime-bin']) return await run(path.resolve(values['runtime-bin']), args);
    if (runtimeVersion !== undefined) {
      if (!/^\d+\.\d+\.\d+(?:-staging\.g[a-f0-9]{12})?$/.test(runtimeVersion))
        throw Error('Set runtimeVersion to an exact @aglit-ai/server version.');
      return await run('npm', ['exec', '--yes', '--package=@aglit-ai/server@' + runtimeVersion, '--', 'aglit-server', ...args]);
    }
    return await run('aglit-server', args);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

async function confirmDeployment(apply) {
  if (apply) return true;
  if (!interactive()) {
    process.stdout.write('Preview only. Use --apply for an unattended deployment.\n');
    return false;
  }
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await terminal.question('Apply this deployment? [y/N] ')).trim());
  } finally { terminal.close(); }
}

async function runServer(args, environment) {
  const { values, positionals } = parseArgs({
    args, allowPositionals: true,
    options: {
      config: { type: 'string' }, apply: { type: 'boolean' }, 'probe-auth': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      ...Object.fromEntries(runtimeOptions.map(key => [key, { type: 'string' }])),
    },
  });
  if (values.help || !positionals.length) {
    process.stdout.write(help);
    return 0;
  }
  const [action, name] = positionals;
  const allowed = {
    init: ['config'], validate: ['config', 'probe-auth', ...runtimeOptions],
    check: ['config', 'probe-auth', ...runtimeOptions], start: ['config', ...runtimeOptions],
    deploy: ['config', 'apply'],
  };
  if (positionals.length > 2 || !Object.hasOwn(allowed, action) ||
      name !== undefined && !/^[a-z][a-z0-9-]{0,47}$/.test(name) ||
      Object.keys(values).some(key => !allowed[action].includes(key))) throw Error(help.trim());
  const root = path.join(os.homedir(), '.config', 'aglit');
  const profile = name || (environment === 'production' ? 'local' : environment);
  const legacy = path.join(root, environment, 'server.json');
  const file = path.resolve(values.config || (!name && fs.existsSync(legacy)
    ? legacy : path.join(root, 'server', profile, '.env')));
  const dotenv = path.basename(file) === '.env' || path.basename(file).startsWith('.env.');
  const localTesting = localTestingEnabled();
  if (action === 'init') {
    if (dotenv) await initialize(file, localTesting);
    else init(file);
    return 0;
  }
  const missingFile = !fs.existsSync(file);
  if (missingFile && dotenv && interactive()) await initialize(file, localTesting);
  if (!fs.existsSync(file)) throw Error('No server configuration at ' + file + '. Run aglit server init ' + profile + '.');

  let config, authEnv, env, missing = [];
  if (dotenv) {
    ({ config, authEnv, env, missing } = readProfile(file));
    if (env.AGLIT_MANAGED_RELEASE !== undefined) {
      if (!['deploy', 'validate'].includes(action) || localTesting) {
        throw Error('Use validate or deploy for this managed server environment.');
      }
      const { prepareManagedRelease } = require('./server-managed.cjs');
      const release = prepareManagedRelease(profile, env, config);
      process.stdout.write(JSON.stringify(release.plan, null, 2) + '\n');
      if (action === 'deploy' && await confirmDeployment(values.apply)) await release.deploy();
      return 0;
    }
    if (action === 'deploy') missing.push(...missingTarget(config, localTesting));
    if (missing.length && interactive() && !missingFile) {
      await initialize(file, localTesting);
      ({ config, authEnv, env, missing } = readProfile(file));
      if (action === 'deploy') missing.push(...missingTarget(config, localTesting));
    }
    if (missing.length) throw Error('Finish ' + file + ': ' + missing.join('; ') + '.');
  } else {
    config = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw Error('Server configuration must be an object.');
  }

  if (action === 'deploy' || action === 'validate' && (localTesting || config.deployment?.provider && config.deployment.provider !== 'local')) {
    const confirm = action === 'validate' ? async () => false : () => confirmDeployment(values.apply);
    if (localTesting) {
      const secretFile = path.join(path.dirname(file), 'auth.env');
      await deployLocalTest(config, { file, authEnv: authEnv ?? (fs.existsSync(secretFile) ? privateText(secretFile) : ''), confirm });
    } else {
      const { deployment, runtimeVersion, ...settings } = config;
      await serverDeployment(deployment, {
        confirm, directory: path.dirname(file), deploymentEnv: env,
        serverConfig: authEnv === undefined ? undefined : { settings, authEnv },
      });
    }
    return 0;
  }
  if (action === 'start' && config.deployment?.provider && config.deployment.provider !== 'local') {
    throw Error('This profile is a deployment target. Run aglit server deploy ' + profile + '.');
  }
  return runLocal(action === 'validate' ? 'check' : action, file, config, values, authEnv);
}

module.exports = { runServer, confirmDeployment };
