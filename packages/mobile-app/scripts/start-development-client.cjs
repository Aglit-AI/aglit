#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawn, spawnSync} = require('node:child_process');
const {serveDevelopmentMetroOnDemand} = require('./on-demand-development-metro.cjs');

function start(output) {
  const sourceRoot = path.resolve(__dirname, '../../..');
  const pipeline = fs.realpathSync(path.join(os.homedir(), '.aglit-ai/pipelines'));
  if (!path.isAbsolute(output) || !output.startsWith(pipeline + path.sep) || fs.realpathSync(output) !== output) throw Error('Canonical isolated development output required');
  const manifest = JSON.parse(fs.readFileSync(path.join(output, 'development-client.json'), 'utf8'));
  const origins = require('../../../scripts/dev/private-dev-origins.cjs').privateDevOrigins();
  // The account origin is fixed. Existing signed Dev clients also use the
  // original Metro transport, which the gateway serves separately.
  const metroOrigins = [`https://${origins.metroHost}`, 'https://metro.aglit.app'];
  if (manifest.kind !== 'aglit-isolated-ios-development-client-v1' ||
      manifest.sourceRoot !== sourceRoot || manifest.bundleId !== 'ai.aglit.mobile.dev' ||
      manifest.scheme !== 'aglit-ai-dev' || manifest.appOrigin !== origins.appOrigin ||
      !metroOrigins.includes(manifest.metroOrigin)) throw Error('Separate Aglit Dev client required');
  const env = {...process.env};
  // Platform overrides and Expo's dotenv loader must not restore production.
  for (const key of Object.keys(env)) if (key.startsWith('EXPO_PUBLIC_') || key === 'CI') delete env[key];
  const filename = path.join(output, 'metro.env');
  const stat = fs.lstatSync(filename);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid() || stat.mode & 0o077 || stat.size > 16384) throw Error('Private development environment required');
  for (const line of fs.readFileSync(filename, 'utf8').trim().split('\n')) {
    const index = line.indexOf('='), key = line.slice(0, index), value = line.slice(index + 1);
    if (index < 1 || !/^(EXPO_PUBLIC_[A-Z_]+|EXPO_PACKAGER_PROXY_URL|EXPO_NO_DOTENV)$/.test(key) || /[\r\0]/.test(value)) throw Error('Development-only public configuration required');
    if (/aglit\.ai/.test(value) && !(/^EXPO_PUBLIC_DOMAIN(?:_IOS)?$/.test(key) && value === origins.domainRoot)) {
      let url; try {url = new URL(value);} catch {throw Error('Development-only public configuration required');}
      if (url.protocol !== 'https:' || ![origins.appHost, origins.metroHost].includes(url.hostname) ||
          url.username || url.password || url.port) throw Error('Development-only public configuration required');
    }
    env[key] = value;
  }
  if (env.EXPO_PUBLIC_ENVIRONMENT_IOS !== 'development' || env.EXPO_PUBLIC_API_BASE_URL_IOS !== `${origins.appOrigin}/api` || env.EXPO_PACKAGER_PROXY_URL !== manifest.metroOrigin || env.EXPO_NO_DOTENV !== '1') throw Error('Private development endpoints required');
  // Missing/broken Watchman must use the directory-pruning Node crawler,
  // rather than system find walking every native build before filtering it.
  if (env.AGLIT_METRO_USE_WATCHMAN === undefined) {
    const watchman = spawnSync('watchman', ['list-capabilities', '--output-encoding=json', '--no-pretty', '--no-spawn'], {env, timeout: 15000, stdio: 'ignore'});
    if (watchman.status !== 0 && watchman.error?.code !== 'ETIMEDOUT') env.AGLIT_METRO_USE_WATCHMAN = '0';
  }
  Object.assign(env, {NODE_ENV: 'development', EXPO_OFFLINE: '1', EXPO_NO_TELEMETRY: '1', TMPDIR: path.join(output, 'metro-tmp')});
  fs.mkdirSync(env.TMPDIR, {recursive: true, mode: 0o700});
  // One worker runs transforms inside Metro's HTTP process; two keep it responsive.
  const launch = port => spawn(process.execPath, [__filename, '--metro-child', 'start', '--dev-client', '--scheme', manifest.scheme, '--localhost', '--port', String(port), '--max-workers', '2'], {cwd: path.join(output, 'source/packages/mobile-app'), env: {...env, AGLIT_METRO_PRIVATE_PORT: String(port)}, stdio: ['inherit', 'inherit', 'inherit', 'ipc']});
  const metro = serveDevelopmentMetroOnDemand({launch, metroOrigin: manifest.metroOrigin});
  metro.server.once('error', error => {console.error(error.message); process.exit(1);});
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void metro.close().finally(() => process.exit(0)));
  return metro;
}
module.exports = {start};
if (require.main === module && process.argv[2] === '--metro-child') {
  // A LaunchAgent restart must not leave an orphan holding the private port.
  if (process.connected) process.once('disconnect', () => process.exit(1));
  // Expo 54's --localhost changes advertised URLs but omits the listen host.
  // Scope the missing bind option to this process, preserving shared installs.
  const cliPackage = require.resolve('@expo/cli/package.json');
  if (JSON.parse(fs.readFileSync(cliPackage, 'utf8')).version !== '54.0.24') throw Error('Revalidate private Metro binding for the installed Expo CLI');
  const forkFile = path.join(path.dirname(cliPackage), 'build/src/start/server/metro/runServer-fork.js');
  const fork = require(forkFile);
  const runServer = fork.runServer;
  const privateRunServer = async (bundler, config, options, ...rest) => {
    if (String(config.server.port) !== process.env.AGLIT_METRO_PRIVATE_PORT || fs.realpathSync(config.projectRoot) !== fs.realpathSync(process.cwd())) throw Error('Original private Metro project required');
    const active = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), '../../../development-client.json'), 'utf8'));
    const servingRoot = fs.realpathSync(path.resolve(__dirname, '../../..'));
    if (fs.realpathSync(active.sourceRoot) !== servingRoot) throw Error('Native proof must match the actual serving source');
    const running = await runServer(bundler, config, {...options, host: '127.0.0.1'}, ...rest);
    require('./development-native-compatibility.cjs').installServerProof(running.server, servingRoot, [config.projectRoot, ...(config.watchFolders || [])]);
    return running;
  };
  require.cache[forkFile].exports = {...fork, runServer: privateRunServer};
  const cli = path.join(path.resolve(__dirname, '../../..'), 'node_modules/expo/bin/cli');
  process.argv = [process.execPath, cli, ...process.argv.slice(3)];
  require(cli);
} else if (require.main === module) start(path.resolve(process.argv[2]));
