'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const local = require('./deployer-file-secrets.cjs');

const controlProject = 'aglit-deploy-bundle-control';
const scopeRecord = 'team-scope-v2';
const bundleFormat = 'aglit-deploy-bundle-v2';
const maxSecretBytes = 1024 * 1024;
const maxBundleBytes = 24 * maxSecretBytes;
const maxEntries = 64;
const validName = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/.test(value);
const hash = value => crypto.createHash('sha256').update(value).digest('hex');

function requireCondition(condition, message) {
  if (!condition) throw Object.assign(new Error(message), { code: 'DEPLOYER_BUNDLE_INVALID' });
}

function deploymentScope(apiOrigin, teamId) {
  requireCondition(typeof apiOrigin === 'string' && apiOrigin.length <= 512 &&
    typeof teamId === 'string' && /^[a-zA-Z0-9._:-]{1,128}$/.test(teamId),
  'Supply the Public API origin and canonical team ID.');
  let url;
  try {
    url = new URL(apiOrigin);
  } catch {
    requireCondition(false, 'Invalid Public API origin.');
  }
  const loopback = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  requireCondition((url.protocol === 'https:' || loopback) &&
    !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash,
  'Use the HTTPS Public API origin, or an HTTP loopback origin for development.');
  return { apiOrigin: url.origin, teamId };
}

function sameScope(left, right) {
  return left?.apiOrigin === right.apiOrigin && left?.teamId === right.teamId;
}

function teamNamespace(scope) {
  // A filesystem-safe prefix also supports Personal Team IDs containing ':'.
  return 'team-' + hash(JSON.stringify([scope.apiOrigin, scope.teamId]));
}

function configuredScope() {
  const bytes = readControl(scopeRecord);
  if (!bytes) return null;
  const { apiOrigin, teamId } = JSON.parse(bytes);
  return deploymentScope(apiOrigin, teamId);
}

function requireScope() {
  const scope = configuredScope();
  requireCondition(scope, 'Initialize this private deploy store with its API origin and team ID.');
  return scope;
}

function readControl(name) {
  local.assertOutsideSyncedDrive(local.storeDirectory());
  try {
    return Buffer.from(local.operation('read', name, { project: controlProject }).payloadBase64, 'base64');
  } catch (error) {
    if (error.code !== 'DEPLOYER_SECRET_NOT_FOUND') throw error;
    return null;
  }
}

function writeControl(name, value) {
  local.operation('write', name, { project: controlProject, value: Buffer.from(value) });
}

function readFile(file, limit) {
  requireCondition(path.isAbsolute(file) && fs.realpathSync(file) === file, 'Use a canonical absolute file path.');
  const before = fs.lstatSync(file);
  requireCondition(before.isFile() && before.nlink === 1 && before.size <= limit, 'Bundle input must be a bounded regular file.');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
  try {
    const held = fs.fstatSync(fd);
    requireCondition(held.ino === before.ino && held.dev === before.dev && held.size === before.size,
      'Bundle input changed while opening.');
    const bytes = Buffer.alloc(held.size);
    let offset = 0;
    while (offset < bytes.length) {
      const count = fs.readSync(fd, bytes, offset, bytes.length - offset);
      requireCondition(count > 0, 'Bundle input changed while reading.');
      offset += count;
    }
    const after = fs.fstatSync(fd);
    requireCondition(after.mtimeMs === held.mtimeMs && after.ctimeMs === held.ctimeMs && after.size === held.size,
      'Bundle input changed while reading.');
    return bytes;
  } finally {
    fs.closeSync(fd);
  }
}

function readPrivateKey(role) {
  const secret = readControl(role + '-team-key');
  requireCondition(secret, 'Initialize this runner or publisher key first.');
  try {
    return crypto.createPrivateKey(secret);
  } finally {
    secret.fill(0);
  }
}

function ensureKey(role, scope) {
  requireCondition(role === 'runner' || role === 'publisher', 'Choose runner or publisher.');
  return local.withProjectLock(controlProject, 'initialize-team-scope', () => {
    const previous = configuredScope();
    requireCondition(!previous || sameScope(previous, scope),
      'This private deploy store belongs to another team or API deployment.');
    if (!previous) writeControl(scopeRecord, JSON.stringify(scope));
    const existing = readControl(role + '-team-key');
    if (existing) {
      try {
        return crypto.createPublicKey(crypto.createPrivateKey(existing)).export({ type: 'spki', format: 'pem' });
      } finally {
        existing.fill(0);
      }
    }
    const { privateKey, publicKey } = role === 'runner'
      ? crypto.generateKeyPairSync('rsa', { modulusLength: 3072 })
      : crypto.generateKeyPairSync('ed25519');
    const privatePem = Buffer.from(privateKey.export({ type: 'pkcs8', format: 'pem' }));
    try {
      writeControl(role + '-team-key', privatePem);
    } finally {
      privatePem.fill(0);
    }
    return publicKey.export({ type: 'spki', format: 'pem' });
  });
}

function publicKey(pem, kind) {
  const key = crypto.createPublicKey(pem);
  requireCondition(key.asymmetricKeyType === kind &&
    (kind !== 'rsa' || key.asymmetricKeyDetails.modulusLength >= 3072), 'Unexpected deploy bundle public key type.');
  return key;
}

function readPublicKey(file, role, scope) {
  const record = JSON.parse(readFile(file, 16 * 1024));
  requireCondition(record?.version === 2 && record.role === role &&
    typeof record.publicKey === 'string' && sameScope(record, scope),
    'Deploy public key belongs to another team or API deployment.');
  return publicKey(record.publicKey, role === 'runner' ? 'rsa' : 'ed25519');
}

function recipientId(key) {
  return hash(key.export({ type: 'spki', format: 'der' }));
}

function bundleId(file, scope) {
  requireCondition(path.basename(path.dirname(file)) === teamNamespace(scope),
    'Deploy bundle path must use this team’s namespace.');
  const id = path.basename(file, '.bundle.json');
  requireCondition(validName(id) && path.basename(file) === id + '.bundle.json', 'Use a named .bundle.json file.');
  return id;
}

function validProject(project) {
  return validName(project) && project !== controlProject;
}

function validRevision(revision) {
  return Number.isSafeInteger(revision) && revision > 0;
}

function decode(value, size) {
  requireCondition(typeof value === 'string', 'Invalid deploy bundle encoding.');
  const bytes = Buffer.from(value, 'base64');
  requireCondition(bytes.toString('base64') === value && (size === undefined || bytes.length === size),
    'Invalid deploy bundle encoding.');
  return bytes;
}

function validateEntries(entries) {
  requireCondition(Array.isArray(entries) && entries.length > 0 && entries.length <= maxEntries &&
    new Set(entries.map(entry => entry?.name)).size === entries.length, 'Invalid or duplicate deploy bundle entries.');
  for (const entry of entries) {
    requireCondition(entry && validName(entry.name) && validName(entry.generation) &&
      typeof entry.updatedAt === 'string' && Number.isFinite(Date.parse(entry.updatedAt)),
    'Invalid deploy bundle entry metadata.');
    const bytes = decode(entry.payloadBase64);
    const valid = bytes.length <= maxSecretBytes;
    bytes.fill(0);
    requireCondition(valid, 'Deploy bundle entry exceeds the private file limit.');
  }
}

function publish(file, project, revision, recipients, names) {
  const scope = requireScope();
  const id = bundleId(file, scope);
  requireCondition(validProject(project) && validRevision(revision), 'An exact project and positive bundle revision are required.');
  requireCondition(names.length > 0 && names.length <= maxEntries && new Set(names).size === names.length &&
    names.every(validName), 'Select a unique list of local deploy secret names.');
  requireCondition(recipients.length > 0 && recipients.length <= 32, 'Select up to 32 authorized runner public keys.');
  const directory = path.dirname(file);
  requireCondition(fs.realpathSync(directory) === directory, 'Bundle output must be a canonical path.');
  for (let at = directory; ; at = path.dirname(at)) {
    requireCondition(!fs.existsSync(path.join(at, '.git')), 'Publish bundles outside Git.');
    if (path.dirname(at) === at) break;
  }

  const keys = recipients.map(input => readPublicKey(input, 'runner', scope));
  requireCondition(new Set(keys.map(recipientId)).size === keys.length, 'Duplicate deploy bundle recipient.');
  const publisher = readPrivateKey('publisher');
  const entries = names.map(name => {
    const { generation, updatedAt, payloadBase64 } = local.operation('read', name, { project });
    return { name, generation, updatedAt, payloadBase64 };
  });
  const plaintext = Buffer.from(JSON.stringify({ project, id, revision, entries }));
  const key = crypto.randomBytes(32);
  try {
    requireCondition(plaintext.length <= 12 * maxSecretBytes, 'Deploy bundle is too large.');
    const nonce = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const wrappedKeys = keys.map(recipient => ({
      id: recipientId(recipient),
      key: crypto.publicEncrypt({ key: recipient, oaepHash: 'sha256' }, key).toString('base64')
    }));
    const body = Buffer.from(JSON.stringify({
      format: bundleFormat, ...scope, wrappedKeys, nonce: nonce.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'), ciphertext: ciphertext.toString('base64')
    }));
    const signature = crypto.sign(null, body, publisher).toString('base64');
    const output = Buffer.from(JSON.stringify({ body: body.toString('base64'), signature }) + '\n');
    requireCondition(output.length <= maxBundleBytes, 'Encrypted deploy bundle is too large.');
    const temporary = path.join(directory, '.' + id + '.' + crypto.randomUUID() + '.tmp');
    try {
      fs.writeFileSync(temporary, output, { mode: 0o600, flag: 'wx' });
      // Publishing a new revision at a different path lets each runner bind
      // after sync without interrupting deploys pinned to the earlier revision.
      requireCondition(!fs.existsSync(file), 'Publish the new revision under a new bundle filename.');
      fs.linkSync(temporary, file);
    } finally {
      if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    }
    return { ...scope, project, revision, names, recipients: keys.map(recipientId) };
  } finally {
    key.fill(0);
    plaintext.fill(0);
  }
}

function open(file, project, publisherPem, scope) {
  try {
    const id = bundleId(file, scope);
    const sealed = readFile(file, maxBundleBytes);
    const { body: encoded, signature } = JSON.parse(sealed);
    const body = decode(encoded);
    const publisher = publicKey(publisherPem, 'ed25519');
    requireCondition(crypto.verify(null, body, publisher, decode(signature, 64)), 'Deploy bundle publisher signature did not match.');
    const envelope = JSON.parse(body);
    requireCondition(envelope.format === bundleFormat,
      'Unsupported deploy bundle format. Republish a team-scoped bundle.');
    requireCondition(sameScope(envelope, scope), 'Deploy bundle belongs to another team or API deployment.');
    const { wrappedKeys, nonce, tag, ciphertext } = envelope;
    requireCondition(Array.isArray(wrappedKeys) && wrappedKeys.length <= 32, 'Invalid deploy bundle recipients.');
    const runner = readPrivateKey('runner');
    const target = recipientId(crypto.createPublicKey(runner));
    const match = wrappedKeys.filter(entry => entry.id === target);
    requireCondition(match.length === 1, 'This runner is not a recipient of the deploy bundle.');
    const key = crypto.privateDecrypt({ key: runner, oaepHash: 'sha256' }, decode(match[0].key));
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, decode(nonce, 12));
      decipher.setAuthTag(decode(tag, 16));
      const plaintext = Buffer.concat([decipher.update(decode(ciphertext)), decipher.final()]);
      try {
        const document = JSON.parse(plaintext);
        requireCondition(document.project === project && document.id === id && validRevision(document.revision),
          'Deploy bundle project, name or revision did not match.');
        validateEntries(document.entries);
        return { ...document, digest: hash(sealed) };
      } finally {
        plaintext.fill(0);
      }
    } finally {
      key.fill(0);
    }
  } catch (error) {
    if (error.code === 'DEPLOYER_BUNDLE_INVALID') throw error;
    requireCondition(false, 'Deploy bundle could not be opened. Check local sync, publisher trust and runner access.');
  }
}

function bindingId(project, scope) {
  return 'binding-v2-' + hash(JSON.stringify([scope.apiOrigin, scope.teamId, project]));
}

function binding(project, scope) {
  const bytes = scope && readControl(bindingId(project, scope));
  return bytes && JSON.parse(bytes);
}

function bind(file, project, publisherFile) {
  requireCondition(validProject(project), 'An exact deploy project is required.');
  const scope = requireScope();
  const publisher = readPublicKey(publisherFile, 'publisher', scope).export({ type: 'spki', format: 'pem' });
  const id = bindingId(project, scope);
  return local.withProjectLock(controlProject, id + '-setup', () => {
    const { revision, entries, digest } = open(file, project, publisher, scope);
    const previous = binding(project, scope);
    requireCondition(!previous || revision > previous.revision ||
      (revision === previous.revision && digest === previous.digest),
    'Use a newer bundle revision to replace the current binding.');
    const names = entries.map(entry => entry.name);
    // A name retired by the publisher must not reveal an older local copy.
    const boundNames = [...new Set([...(previous?.names ?? []), ...names])];
    writeControl(id, JSON.stringify({ file, publisher, revision, digest, names: boundNames }));
    return { ...scope, project, revision, names };
  });
}

function operation(action, name, project) {
  requireCondition(validProject(project), 'Reserved deploy credential project.');
  const scope = configuredScope();
  const configured = binding(project, scope);
  if (!configured) {
    requireCondition(!readControl('binding-' + hash(project)),
      'Unscoped deploy bundle bindings are disabled. Republish and bind for this team.');
  }
  if (!configured?.names.includes(name)) return null;
  requireCondition(action !== 'write', 'Update this credential at the bundle publisher.');
  const { entries, digest } = open(configured.file, project, configured.publisher, scope);
  requireCondition(digest === configured.digest, 'Deploy bundle changed. Bind the authorized revision on this runner.');
  const entry = entries.find(item => item.name === name);
  requireCondition(entry, 'Required credential is absent from the authorized deploy bundle.');
  const bytes = decode(entry.payloadBase64);
  try {
    return {
      version: 1, generation: entry.generation, parts: 1, bytes: bytes.length,
      sha256: hash(bytes), updatedAt: entry.updatedAt,
      ...(action === 'read' ? { payloadBase64: entry.payloadBase64 } : {})
    };
  } finally {
    bytes.fill(0);
  }
}

module.exports = { operation };

if (require.main === module) {
  try {
    const [action, ...args] = process.argv.slice(2);
    if (action === 'key' && args.length === 3) {
      const [role, apiOrigin, teamId] = args;
      const scope = deploymentScope(apiOrigin, teamId);
      console.log(JSON.stringify({ version: 2, role, ...scope, publicKey: ensureKey(role, scope) }));
    } else if (action === 'namespace' && args.length === 2) {
      console.log(teamNamespace(deploymentScope(...args)));
    } else if (action === 'publish' && args.length >= 6) {
      const [file, project, revision, ...inputs] = args;
      const divider = inputs.indexOf('--');
      requireCondition(divider > 0 && divider < inputs.length - 1, 'Separate public key paths from secret names with --.');
      console.log(JSON.stringify(publish(file, project, Number(revision), inputs.slice(0, divider), inputs.slice(divider + 1))));
    } else if (action === 'bind' && args.length === 3) {
      console.log(JSON.stringify(bind(...args)));
    } else {
      const help = [
        'deployer-secret-bundle.cjs key runner|publisher <api-origin> <team-id> (prints public key and scope only)',
        'deployer-secret-bundle.cjs namespace <api-origin> <team-id>',
        'deployer-secret-bundle.cjs publish <absolute-bundle-file> <project> <revision> <runner-public-key>... -- <secret-name>...',
        'deployer-secret-bundle.cjs bind <absolute-bundle-file> <project> <trusted-publisher-public-key>'
      ].join('\n');
      if (action === '--help' && !args.length) console.log(help);
      else requireCondition(false, help);
    }
  } catch (error) {
    console.error(error.code === 'DEPLOYER_BUNDLE_INVALID' || /^DEPLOYER_(SECRET|FILE)_/.test(error.code || '')
      ? error.message : 'Deploy bundle operation failed. Check private key storage and bundle paths.');
    process.exitCode = 1;
  }
}
