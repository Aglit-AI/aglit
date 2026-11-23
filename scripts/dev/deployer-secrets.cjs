'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const DEFAULT_PROJECT = 'peak-tide-473203-f4';
const SERVICE = 'ai.aglit.deployer-secrets.v1';
const valid = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/.test(value);
// Names come from the calling deploy command. Resolve only its exact credential.
function driveCredential(project, name, action) {
  const root = path.join(os.homedir(), 'aglit-ai', 'Staging Deploy Credentials');
  const directory = project === DEFAULT_PROJECT ? root : path.join(root, project);
  const matches = ['.json', '.txt', '.bin'].map(ext => path.join(directory, name + ext)).filter(file => {
    try {
      fs.lstatSync(file);
      return true;
    } catch (error) {
      if (error.code === 'ENOENT') return false;
      throw error;
    }
  });
  if (!matches.length) return null;
  if (matches.length !== 1) throw Error('Multiple Drive files match the requested deploy credential.');
  const [file] = matches;
  let fd;
  try {
    if (fs.realpathSync(file) !== file) throw Error('Drive credential must use its canonical path.');
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size === 0 || stat.size > 1024 * 1024) throw Error('Invalid Drive credential file.');
    const bytes = Buffer.alloc(stat.size);
    try {
      let offset = 0;
      while (offset < bytes.length) {
        const count = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
        if (!count) throw Error('Drive credential changed during read.');
        offset += count;
      }
      const after = fs.fstatSync(fd);
      if (after.size !== stat.size || after.ctimeMs !== stat.ctimeMs) throw Error('Drive credential changed during read.');
      const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
      return {version: 1, generation: sha256, parts: 1, bytes: bytes.length, sha256, updatedAt: stat.mtime.toISOString(),
        ...(action === 'read' ? {payloadBase64: bytes.toString('base64')} : {})};
    } finally {
      bytes.fill(0);
    }
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
function operation(action, name, {project = DEFAULT_PROJECT, value} = {}) {
  if (!valid(project) || !valid(name) || !['read', 'write', 'describe'].includes(action) || action === 'write' && (!Buffer.isBuffer(value) || value.length > 1024 * 1024)) throw Error('Invalid deployer credential request');
  const local = require('./deployer-file-secrets.cjs');
  // The team store comes first: the desktop Pipeline runtime rebuilds it from
  // the deploy secrets the team shares over its enrolled credential channel.
  const team = path.join(os.homedir(), '.aglit-ai', 'pipelines', 'deploy-credentials');
  if (action !== 'write' && !process.env.AGLIT_DEPLOY_SECRETS_DIR && fs.existsSync(path.join(team, project, name + '.json')))
    return local.withStoreDirectory(team, () => local.operation(action, name, {project}));
  const shared = require('./deployer-secret-bundle.cjs').operation(action, name, project);
  if (shared) return shared;
  try {
    return local.operation(action, name, {project, value});
  } catch (error) {
    if (error.code === 'DEPLOYER_SECRET_NOT_FOUND' && action !== 'write' &&
        !process.env.AGLIT_DEPLOY_SECRETS_DIR) {
      const directory = path.join(os.homedir(), '.aglit-ai', 'deploy', 'staging-drive-reader');
      const bound = local.withStoreDirectory(directory, () =>
        require('./deployer-secret-bundle.cjs').operation(action, name, project));
      if (bound) return bound;
      const synced = driveCredential(project, name, action);
      if (synced) return synced;
    }
    throw error;
  }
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
