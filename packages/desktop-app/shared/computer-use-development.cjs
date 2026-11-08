'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { assertIsolatedDevUserDataPath } = require('./user-data-isolation');

/** Staging is an installed npm CLI environment, never a source runtime. */
function assertDevelopmentOnlySourceProfile(root, env = process.env) {
  const reject = () => { throw Error('Staging must start through the npm CLI: aglit --environment staging ui. Source/Vite launch is not supported.'); };
  if (env.AGLIT_CLI_ENVIRONMENT === 'staging' || env.AGLIT_DESKTOP_ENVIRONMENT === 'staging') reject();
  const origins = [env.AGLIT_PUBLIC_API_URL, env.AGLIT_PUBLIC_API_BASE_URL, env.AGLIT_LOCAL_PUBLIC_API_ORIGIN, env.AGLIT_APP_ORIGIN];
  const file = path.join(root, 'development.json');
  if (fs.existsSync(file)) {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16384) throw Error('Bounded source development configuration required');
    origins.push(JSON.parse(fs.readFileSync(file, 'utf8')).publicApiOrigin);
  }
  for (const origin of origins) {
    if (typeof origin !== 'string' || !origin.trim()) continue;
    let hostname; try { hostname = new URL(origin).hostname; } catch { continue; }
    if (hostname.toLowerCase() === 'staging.aglit.ai') reject();
  }
}

/** Explicit source-only profile. Never adopts an installed Computer Use identity. */
function readComputerUseDevelopment(env = process.env) {
  if (!env.AGLIT_DEV_COMPUTER_USE_ROOT) return null;
  if (env.NODE_ENV !== 'development') throw Error('Computer Use source profile requires development mode');
  const root = env.AGLIT_DEV_COMPUTER_USE_ROOT;
  if (!path.isAbsolute(root) || fs.realpathSync(root) !== root) throw Error('Canonical development profile required');
  const base = process.platform === 'darwin' ? path.join(os.homedir(), 'Library/Application Support') : process.platform === 'win32' ? env.APPDATA || path.join(os.homedir(), 'AppData/Roaming') : path.join(os.homedir(), '.config');
  for (const name of ['Aglit Computer Use', 'Aglit AI']) assertIsolatedDevUserDataPath(root, path.join(base, name));
  assertDevelopmentOnlySourceProfile(root, env);
  const file = path.join(root, 'installation.json');
  for (const entry of [root, file]) {
    const stat = fs.lstatSync(entry);
    if (stat.isSymbolicLink() || process.platform !== 'win32' && (stat.uid !== process.getuid() || stat.mode & 0o077)) throw Error('Private development profile required');
  }
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > 65536 || stat.nlink !== 1) throw Error('Invalid source profile receipt');
  const receipt = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (receipt.kind !== 'aglit-computer-use-development-v1' || receipt.root !== root || receipt.profile !== path.join(root, 'profile') ||
      receipt.sourceRoot !== env.AGLIT_DEV_SOURCE_ROOT || !path.isAbsolute(receipt.sourceRoot) || fs.realpathSync(receipt.sourceRoot) !== receipt.sourceRoot || !fs.existsSync(path.join(receipt.sourceRoot, 'packages/desktop-app/package.json')) || typeof receipt.executable !== 'string' || fs.realpathSync(receipt.executable) !== receipt.executable ||
      !Array.isArray(receipt.ports) || receipt.ports.length !== 5 || receipt.ports.some(port => !Number.isSafeInteger(port) || port < 1024 || port > 65535) || new Set(receipt.ports).size !== 5)
    throw Error('Source profile receipt differs');
  return receipt;
}
function readDevelopmentConfiguration(env = process.env) {
  const receipt = readComputerUseDevelopment(env);
  if (!receipt) return {};
  const file = path.join(receipt.root, 'development.json');
  if (!fs.existsSync(file)) return {};
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 16384 ||
      process.platform !== 'win32' && (stat.uid !== process.getuid() || stat.mode & 0o077))
    throw Error('Private development configuration required');
  const value = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!value || Object.keys(value).some(key => !['publicApiOrigin', 'tailscaleOrigin'].includes(key)))
    throw Error('Unknown source development configuration');
  return value;
}
function resolveComputerUseDevelopmentNativeEnvironment(env = process.env) {
  const receipt = readComputerUseDevelopment(env);
  if (!receipt) return {};
  const file = path.join(receipt.root, 'native-helpers.json');
  if (!fs.existsSync(file)) return {};
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 16384 ||
      process.platform !== 'win32' && (stat.uid !== process.getuid() || stat.mode & 0o077))
    throw Error('Private development native helper configuration required');
  const helpers = JSON.parse(fs.readFileSync(file, 'utf8'));
  const names = {screenCapture: 'AGLIT_SCK_HELPER_PATH', computerUseBundle: 'AGLIT_DEV_CODEX_COMPUTER_USE_BUNDLE', windowsInput: 'AGLIT_WINDOWS_INPUT_HELPER_PATH'};
  if (!helpers || typeof helpers !== 'object' || Array.isArray(helpers) || Object.keys(helpers).some(key => !Object.hasOwn(names, key)))
    throw Error('Unknown development native helper configuration');
  for (const helper of Object.values(helpers)) {
    if (typeof helper !== 'string' || !path.isAbsolute(helper) || fs.realpathSync(helper) !== helper)
      throw Error('Canonical existing development native helper required');
  }
  return Object.fromEntries(Object.entries(names).flatMap(([key, name]) => helpers[key] && !env[name] ? [[name, helpers[key]]] : []));
}
function resolveComputerUseDevelopmentPublicOrigin(env = process.env) {
  const config = readDevelopmentConfiguration(env);
  const url = new URL(env.AGLIT_DEV_PUBLIC_API_BASE_URL || config.publicApiOrigin || 'https://console.aglit.app');
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))) ||
      url.username || url.password || url.search || url.hash || !['/', '/api', '/api/'].includes(url.pathname))
    throw Error('Development Public API must be an HTTPS origin or loopback HTTP origin');
  return url.origin;
}
function resolveComputerUseDevelopmentTailscaleOrigin(env = process.env) {
  return env.AGLIT_DEV_TAILSCALE_ORIGIN || readDevelopmentConfiguration(env).tailscaleOrigin || null;
}
module.exports = { readComputerUseDevelopment, resolveComputerUseDevelopmentNativeEnvironment, resolveComputerUseDevelopmentPublicOrigin, resolveComputerUseDevelopmentTailscaleOrigin };

module.exports.assertDevelopmentOnlySourceProfile = assertDevelopmentOnlySourceProfile;
