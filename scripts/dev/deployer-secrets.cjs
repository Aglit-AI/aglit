'use strict';
const fs = require('node:fs');
const path = require('node:path');
const DEFAULT_PROJECT = 'peak-tide-473203-f4';
const SERVICE = 'ai.aglit.deployer-secrets.v1';
const valid = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/.test(value);
function operation(action, name, {project = DEFAULT_PROJECT, value} = {}) {
  if (!valid(project) || !valid(name) || !['read', 'write', 'describe'].includes(action) || action === 'write' && (!Buffer.isBuffer(value) || value.length > 1024 * 1024)) throw Error('Invalid deployer credential request');
  const shared = require('./deployer-secret-bundle.cjs').operation(action, name, project);
  return shared ?? require('./deployer-file-secrets.cjs').operation(action, name, {project, value});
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
    if (action === '--help' && !name) { console.log('deployer-secrets.cjs import|check|materialize <name> [--project <project>] [--file <private-file>]. Uses private deploy files outside source; never prints credential values.'); }
    else {
      const options = {};
      for (let i = 0; i < args.length; i += 2) {
        if (!['--project', '--file'].includes(args[i]) || !args[i + 1] || Object.hasOwn(options, args[i])) throw Error('Invalid credential command');
        options[args[i]] = args[i + 1];
      }
      if (!['import', 'check', 'materialize'].includes(action) || !valid(name) || options['--project'] !== undefined && !valid(options['--project']) || (action !== 'check') !== Boolean(options['--file'])) throw Error('Use import or materialize with --file, or check without --file');
      const scoped = {project: options['--project'] || DEFAULT_PROJECT};
      if (action === 'import') {
        const file = path.resolve(options['--file']), stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024 || process.platform !== 'win32' && (stat.mode & 0o077)) throw Error('A bounded private regular input file is required');
        writeSecret(name, fs.readFileSync(file), scoped);
      }
      if (action === 'materialize') {
        const entry = require('./deployer-secret-bundle.cjs').operation('read', name, scoped.project);
        if (!entry) throw Object.assign(new Error('Bind this named credential before materializing it.'),
          { code: 'DEPLOYER_BUNDLE_INVALID' });
        const contents = Buffer.from(entry.payloadBase64, 'base64');
        try {
          require('./deployer-file-secrets.cjs').materializePrivateFile(options['--file'], contents);
        } finally {
          contents.fill(0);
        }
        console.log(JSON.stringify({ name, project: scoped.project, bytes: entry.bytes, sha256: entry.sha256 }));
        return;
      }
      const meta = describeSecret(name, scoped);
      console.log(JSON.stringify({name, project: scoped.project, bytes: meta.bytes, sha256: meta.sha256, updatedAt: meta.updatedAt}));
    }
  } catch (error) { console.error(/^DEPLOYER_/.test(error.code || '') ? error.message : 'Deployer credential operation failed; credential contents withheld.'); process.exitCode = 1; }
}
