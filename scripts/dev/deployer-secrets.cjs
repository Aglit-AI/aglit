'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const DEFAULT_PROJECT = 'peak-tide-473203-f4';
const SERVICE = 'ai.aglit.deployer-secrets.v1';
const valid = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/.test(value);
function operation(action, name, {project = DEFAULT_PROJECT, value} = {}) {
  if (!valid(project) || !valid(name) || !['read', 'write', 'describe'].includes(action) || action === 'write' && (!Buffer.isBuffer(value) || value.length > 1024 * 1024)) throw Error('Invalid deployer credential request');
  const request = {version: 1, operation: action, project, name, ...(action === 'write' ? {payloadBase64: value.toString('base64')} : {})};
  const python = process.env.AGLIT_KEYCHAIN_PYTHON || (process.platform === 'darwin' ? '/usr/bin/python3' : 'python');
  const result = spawnSync(python, [path.join(__dirname, 'deployer-keychain.py')], {input: JSON.stringify(request), encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 60000, maxBuffer: 2 * 1024 * 1024, windowsHide: true});
  let response;
  try { response = JSON.parse(result.stdout); } catch { /* Native failure details may contain credentials. */ }
  if (result.error || result.status !== 0 || response?.ok !== true) {
    const missing = response?.code === 'NOT_FOUND';
    const error = Error(missing ? `Deployer credential ${project}/${name} is missing from ${SERVICE}; provision this device's OS Keychain before deployment.` : 'Deployer OS Keychain is unavailable, locked, or invalid; credential contents withheld. Use the provisioned user\'s GUI deployer session; direct SSH may lack native credential access. No Google or personal-login fallback was attempted.');
    error.code = missing ? 'DEPLOYER_SECRET_NOT_FOUND' : 'DEPLOYER_KEYCHAIN_FAILED';
    if (!result.error && response?.code === 'LOGIN_KEYCHAIN_LOCKED' && response.nativeStatus === -25293) {
      error.loginKeychainLocked = true; error.nativeStatus = -25293;
    }
    throw error;
  }
  return response.result;
}
const readSecret = (name, options) => Buffer.from(operation('read', name, options).payloadBase64, 'base64');
const readSecretText = (name, options) => readSecret(name, options).toString('utf8');
const readSecretJson = (name, options) => { const raw = readSecretText(name, options); try { return JSON.parse(raw); } catch { throw Error('Deployer credential JSON is invalid; credential contents withheld.'); } };
const writeSecret = (name, value, options = {}) => operation('write', name, {...options, value: Buffer.isBuffer(value) ? value : Buffer.from(value, 'utf8')});
const describeSecret = (name, options) => operation('describe', name, options);
const hasSecret = (name, options) => { try { describeSecret(name, options); return true; } catch (error) { if (error.code === 'DEPLOYER_SECRET_NOT_FOUND') return false; throw error; } };
module.exports = {SERVICE, DEFAULT_PROJECT, readSecret, readSecretText, readSecretJson, writeSecret, describeSecret, hasSecret};
if (require.main === module) {
  try {
    const [action, name, ...args] = process.argv.slice(2);
    if (action === '--help' && !name) { console.log('deployer-secrets.cjs import|check <name> [--project <project>] [--file <private-file>]. Uses macOS Keychain or Windows Credential Manager; never prints credential values.'); }
    else {
      const options = {};
      for (let i = 0; i < args.length; i += 2) {
        if (!['--project', '--file'].includes(args[i]) || !args[i + 1] || Object.hasOwn(options, args[i])) throw Error('Invalid credential command');
        options[args[i]] = args[i + 1];
      }
      if (!['import', 'check'].includes(action) || !valid(name) || options['--project'] !== undefined && !valid(options['--project']) || (action === 'import') !== Boolean(options['--file'])) throw Error('Use import with --file, or check without --file');
      const scoped = {project: options['--project'] || DEFAULT_PROJECT};
      if (action === 'import') {
        const file = path.resolve(options['--file']), stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024 || process.platform !== 'win32' && (stat.mode & 0o077)) throw Error('A bounded private regular input file is required');
        writeSecret(name, fs.readFileSync(file), scoped);
      }
      const meta = describeSecret(name, scoped);
      console.log(JSON.stringify({name, project: scoped.project, bytes: meta.bytes, sha256: meta.sha256, updatedAt: meta.updatedAt}));
    }
  } catch (error) { console.error(error.code ? error.message : 'Deployer credential operation failed; credential contents withheld.'); process.exitCode = 1; }
}
