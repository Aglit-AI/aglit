'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { parseArgs } = require('node:util');
const { createInterface } = require('node:readline/promises');
const { initialize, readProfile, interactive } = require('./server-env.cjs');

const { documentationHelp } = require('./ui.cjs');
const usage = 'Use aglit server init|validate|check|start|deploy [ENV]. Run aglit server --help for examples.';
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

function run(command, args, companion, environment) {
  return new Promise((resolve, reject) => {
    if (companion && (companion.exitCode !== null || companion.signalCode)) {
      reject(Error('Managed tsidp stopped before server startup.')); return;
    }
    const child = spawn(command, args, { stdio: 'inherit', ...(environment ? { env: environment } : {}) });
    let companionFailed = false, requestedStop = false;
    const companionExit = () => { companionFailed = !requestedStop; child.kill('SIGTERM'); };
    companion?.once('exit', companionExit);
    const interrupt = () => { requestedStop = true; child.kill('SIGINT'); };
    const terminate = () => { requestedStop = true; child.kill('SIGTERM'); };
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', terminate);
    child.once('error', error => reject(error.code === 'ENOENT'
      ? Error('Executable not found: ' + command) : error));
    child.once('close', (code, signal) => {
      companion?.off('exit', companionExit);
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', terminate);
      resolve(companionFailed ? 1 : code ?? (signal === 'SIGINT' ? 130 : 1));
    });
  });
}

async function runLocal(action, file, config, values, authEnv) {
  if (process.platform === 'win32') throw Error('The self-hosted server requires Unix; deploy can run from Windows.');
  if (Number(process.versions.node.split('.')[0]) < 24 && !values['runtime-bin'])
    throw Error('Install Node 24 or newer, or pass an installed aglit-server with --runtime-bin.');
  const { deployment, runtimeVersion, managedTsidp, openOrangeConfigFile, sharedStorage, ...serverConfig } = config;
  const directory = path.dirname(file);
  const secretFile = path.resolve(values['secrets-file'] || path.join(directory, 'auth.env'));
  const state = path.resolve(values['state-dir'] || path.join(directory, 'state'));
  if (sharedStorage !== undefined && openOrangeConfigFile !== undefined)
    throw Error('Choose one shared storage configuration.');
  if (openOrangeConfigFile && deployment?.provider !== 'open-orange')
    throw Error('Legacy shared storage requires the open-orange target.');
  const sharedEngine = openOrangeConfigFile || sharedStorage !== undefined
    ? require('./server-open-orange.cjs').readSharedEngine(state, true, openOrangeConfigFile, sharedStorage) : null;
  if (sharedEngine) {
    // Never create a different installation identity on another client by accident.
    require('./server-profile-file.cjs').privateText(path.join(state, 'installation-keys.json'));
    if (runtimeVersion && !values['runtime-bin'])
      throw Error('Install the pinned server first and pass --runtime-bin; engine credentials are never given to npm.');
  }
  const runtimeEnvironment = sharedEngine ? {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !['RIVET_ENDPOINT', 'RIVET_TOKEN', 'RIVET_NAMESPACE', 'RIVET_POOL'].includes(key))),
    ...sharedEngine.environment,
  } : undefined;
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-server-')));
  let identity;
  try {
    if (managedTsidp && (action === 'start' || values['probe-auth'])) {
      const lifecycle = require('./server-tsidp.cjs');
      const saved = JSON.parse(lifecycle.readPrivate(path.join(directory, 'tsidp', 'client.json')));
      if (!config.authProviders.some(provider => provider.id === managedTsidp && provider.issuer === saved.client.issuer && provider.clientId === saved.client.clientId))
        throw Error('Managed tsidp client does not match the selected login provider.');
      identity = await lifecycle.start(path.join(directory, 'tsidp'));
      await lifecycle.waitReady(identity, saved.client.issuer);
    }
    // The runtime receives only its documented settings. It reads its secret file directly.
    const runtimeConfig = path.join(temp, 'server.json');
    writeNew(runtimeConfig, JSON.stringify(serverConfig));
    const args = [action, '--config', runtimeConfig, '--state-dir', state];
    args.push('--open-orange');
    if (authEnv !== undefined && !values['secrets-file']) {
      const privateSecrets = path.join(temp, 'auth.env');
      writeNew(privateSecrets, authEnv);
      args.push('--secrets-file', privateSecrets);
    } else if (values['secrets-file'] || fs.existsSync(secretFile)) {
      args.push('--secrets-file', secretFile);
    }
    if (values.license) args.push('--license', path.resolve(values.license));
    if (values['probe-auth']) args.push('--probe-auth');
    if (values['runtime-bin']) return await run(path.resolve(values['runtime-bin']), args, identity?.child, runtimeEnvironment);
    if (runtimeVersion !== undefined) {
      if (!/^\d+\.\d+\.\d+(?:-staging\.g[a-f0-9]{12})?$/.test(runtimeVersion))
        throw Error('Set runtimeVersion to an exact @aglit-ai/server version.');
      return await run('npm', ['exec', '--yes', '--package=@aglit-ai/server@' + runtimeVersion, '--', 'aglit-server', ...args], identity?.child);
    }
    return await run('aglit-server', args, identity?.child, runtimeEnvironment);
  } finally {
    await identity?.stop();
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

async function runManagedRelease(release, action, apply) {
  process.stdout.write(JSON.stringify(release.plan, null, 2) + '\n');
  if (action === 'deploy' && await confirmDeployment(apply)) await release.deploy();
  return 0;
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
    process.stdout.write(documentationHelp('Self hosting'));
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
      Object.keys(values).some(key => !allowed[action].includes(key))) throw Error(usage);
  const root = path.join(os.homedir(), '.config', 'aglit');
  const profile = name || (environment === 'production' ? 'local' : environment);
  const legacy = path.join(root, environment, 'server.json');
  const file = path.resolve(values.config || (!name && fs.existsSync(legacy)
    ? legacy : path.join(root, 'server', profile, '.env')));
  const filename = path.basename(file);
  const dotenv = filename === 'env.config' || filename === '.env' || filename.startsWith('.env.');
  if (action === 'init') {
    if (dotenv) await initialize(file);
    else init(file);
    return 0;
  }
  const missingFile = !fs.existsSync(file);
  const managedTarget = path.join(os.homedir(), '.aglit-ai', 'staging', 'target.json');
  if (missingFile && !values.config && action === 'deploy' && name === 'staging' && fs.existsSync(managedTarget)) {
    const { prepareDefaultStagingRelease } = require('./server-managed.cjs');
    return await runManagedRelease(prepareDefaultStagingRelease(), action, values.apply);
  }
  if (missingFile && dotenv && interactive()) await initialize(file);
  if (!fs.existsSync(file)) throw Error('No server configuration at ' + file + '. Run aglit server init ' + profile + '.');

  let config, authEnv, env, missing = [];
  if (dotenv) {
    ({ config, authEnv, env, missing } = readProfile(file));
    if (env.AGLIT_MANAGED_RELEASE !== undefined) {
      if (!['deploy', 'validate'].includes(action)) {
        throw Error('Use validate or deploy for this managed server environment.');
      }
      const { prepareManagedRelease } = require('./server-managed.cjs');
      return await runManagedRelease(prepareManagedRelease(profile, env, config), action, values.apply);
    }
    if (missing.length && interactive() && !missingFile && action !== 'deploy') {
      await initialize(file);
      ({ config, authEnv, missing } = readProfile(file));
    }
    if (missing.length) throw Error('Finish ' + file + ': ' + missing.join('; ') + '.');
  } else {
    config = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw Error('Server configuration must be an object.');
  }

  // A deployment manifest describes the whole host pool. It is not an account
  // profile and must never fall through to starting one server on this machine.
  if (Object.hasOwn(config, 'hosts')) {
    if (!['validate', 'check', 'deploy'].includes(action) ||
        Object.keys(values).some(key => !['config', 'apply'].includes(key)))
      throw Error('Use server validate --config FILE or server deploy --config FILE for a deployment manifest.');
    const plan = require('./server-topology.cjs').deploymentPlan(config);
    if (action === 'deploy' && values.apply)
      throw Error('Unified deployment execution is not implemented yet. No hosts were changed. Use deploy without --apply to preview the topology.');
    process.stdout.write(JSON.stringify(plan, null, 2) + '\n');
    return 0;
  }

  const provider = config.deployment?.provider;
  if (provider && !['local', 'open-orange'].includes(provider)) {
    throw Error('Unsupported server target. Choose local or open-orange for self-hosting.');
  }
  if (action === 'deploy') {
    throw Error('Use aglit server start ' + profile + ' for self-hosting. Deploy is reserved for managed releases.');
  }
  return runLocal(action === 'validate' ? 'check' : action, file, config, values, authEnv);
}

module.exports = { runServer, confirmDeployment };
