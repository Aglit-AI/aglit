'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const source = require('../../../../packages/desktop-app/electron/customer-mac-factory-consumer.schema.json');
const materialSchema = require('./input.schema.json');
const sharedAdminMaterialSchema = require('./input-shared-admin-v1.schema.json');
const sharedAdminSource = require('../../../../packages/host-app/electron/customer-mac-factory-consumer-v3.schema.json');
const buildSchema = require('./build-input.schema.json');
const desktopSigningSchema = require('../customer-desktop-signing.schema.json');
const restoreSchema = require('../../../deploy/customer-controller-restore.schema.json');
const { hasHardenedCodeDirectory } = require('../../../deploy/customer-mac-factory-bundle.cjs');
const publisher = '=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343" and certificate leaf[subject.CN] = "Developer ID Application: Aglit AI, Inc. (8DVJD3J343)"';
const reject = () => new Error('Closed native factory qualification build rejected; original inputs are preserved');
const need = value => { if (!value) throw reject(); };
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

// Same bounded, duplicate-key-denying object grammar as the shared source parser.
// This bootstrap stays dependency-free so unknown input is rejected before compilation.
function parse(raw) {
  need(Buffer.byteLength(raw) <= 65536); let at = 0; let depth = 0;
  const space = () => { while (at < raw.length && /[ \t\r\n]/.test(raw[at])) at++; };
  const string = () => {
    const start = at++; let escaped = false;
    for (; at < raw.length; at++) {
      const c = raw[at];
      if (c === '"' && !escaped) { at++; return JSON.parse(raw.slice(start, at)); }
      need(c.charCodeAt(0) >= 32); escaped = c === '\\' && !escaped;
    }
    throw reject();
  };
  const value = () => {
    space(); need(++depth <= 16);
    try {
      if (raw[at] === '"') return string();
      if (raw[at] === '{') {
        at++; space(); const result = Object.create(null); const keys = new Set();
        if (raw[at] === '}') { at++; return result; }
        for (;;) {
          space(); need(raw[at] === '"'); const key = string(); need(!keys.has(key)); keys.add(key);
          space(); need(raw[at++] === ':'); result[key] = value(); space();
          const next = raw[at++]; if (next === '}') return result; need(next === ',');
        }
      }
      const token = /^(?:true|false|null|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)/.exec(raw.slice(at));
      need(token); at += token[0].length; return JSON.parse(token[0]);
    } finally { depth--; }
  };
  const result = value(); space(); need(at === raw.length); return result;
}

function validate(value, rule, depth = 0, rules = source) {
  need(depth <= 32);
  if (rule.$ref) {
    let resolved;
    if (rule.$ref.startsWith('#/$defs/')) resolved = rules.$defs[rule.$ref.slice(8)];
    else {
      const prefix = rules === source
        ? '../../../../packages/desktop-app/electron/customer-mac-factory-consumer.schema.json#'
        : '../../../../packages/host-app/electron/customer-mac-factory-consumer-v3.schema.json#';
      need(rule.$ref.startsWith(prefix)); const pointer = rule.$ref.slice(prefix.length);
      need(/^\/(?:properties\/(?:tartVersion|factorySourceCommit|workerProtocolSchemaSha256|image|transportHelperSha256|desktopPayload|lifetimeHelper|archive\/properties\/(?:sha256|bytes))|\$defs\/factoryManifest)$/.test(pointer));
      resolved = pointer.slice(1).split('/').reduce((object, key) => object?.[key], rules);
    }
    need(resolved); return validate(value, resolved, depth + 1, rules);
  }
  if (Object.hasOwn(rule, 'const')) need(value === rule.const);
  if (rule.enum) need(rule.enum.includes(value));
  if (rule.type === 'object' || rule.properties || rule.required) {
    need(value && typeof value === 'object' && !Array.isArray(value));
    need(!(rule.required || []).some(key => !Object.hasOwn(value, key)));
    if (rule.additionalProperties === false) need(!Object.keys(value).some(key => !Object.hasOwn(rule.properties || {}, key)));
    for (const [key, child] of Object.entries(rule.properties || {})) if (Object.hasOwn(value, key)) validate(value[key], child, depth + 1, rules);
  }
  if (rule.type === 'string') need(typeof value === 'string' && !value.includes('\0') &&
    (!rule.maxLength || value.length <= rule.maxLength) && (!rule.pattern || new RegExp(rule.pattern).test(value)) &&
    (rule.format !== 'date-time' || /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value)));
  if (rule.type === 'integer') need(Number.isSafeInteger(value) && (rule.minimum === undefined || value >= rule.minimum) &&
    (rule.maximum === undefined || value <= rule.maximum));
  if (rule.type === 'boolean') need(typeof value === 'boolean');
  const matches = candidate => { try { validate(value, candidate, depth + 1, rules); return true; } catch { return false; } };
  for (const candidate of rule.allOf || []) validate(value, candidate, depth + 1, rules);
  if (rule.if && matches(rule.if) && rule.then) validate(value, rule.then, depth + 1, rules);
  if (rule.not) need(!matches(rule.not));
  if (rule.anyOf) need(rule.anyOf.some(matches));
}
function buildInput(raw) { const value = parse(raw); validate(value, buildSchema, 0, buildSchema); return value; }
function materialInput(raw) {
  const value = parse(raw);
  const sharedAdmin = value?.kind === 'aglit-customer-mac-shared-admin-qualification-input-v1';
  validate(value, sharedAdmin ? sharedAdminMaterialSchema : materialSchema, 0, sharedAdmin ? sharedAdminSource : source);
  need(value.manifest.workerSourceCommit === value.factorySourceCommit && value.manifest.workerSchemaSha256 === value.workerProtocolSchemaSha256);
  // The closed material schema fixes the reviewed guardian source, signed hash,
  // size and protocol. Fresh packaging independently admits its native code.
  return value;
}
function result(value, name) {
  if (name === 'receipt' && value?.kind === 'aglit-customer-mac-factory-qualification-build-receipt-v2') name = 'importantReceipt';
  if (name === 'plan' && value?.kind === 'aglit-customer-mac-factory-qualification-build-plan-v2') name = 'importantPlan';
  need(Object.hasOwn(buildSchema.$defs, name)); validate(value, buildSchema.$defs[name], 0, buildSchema); return value;
}
const stamp = s => [s.dev, s.ino, s.uid, s.gid, s.mode, s.nlink, s.size, s.mtimeMs, s.ctimeMs].join(':');
class Custody {
  constructor() { this.files = []; this.directories = []; }
  directory(file, privateDirectory = false) {
    const s = fs.lstatSync(file); need(s.isDirectory() && !s.isSymbolicLink() && s.uid === process.getuid() &&
      !(s.mode & 0o022) && (!privateDirectory || (s.mode & 0o777) === 0o700) && fs.realpathSync(file) === file);
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
    need(fs.fstatSync(fd).ino === s.ino); this.directories.push({ file, fd, dev: s.dev, ino: s.ino, mode: s.mode, uid: s.uid });
  }
  file(file, maximum, privateFile = false) {
    const s = fs.lstatSync(file); need(s.isFile() && !s.isSymbolicLink() && s.uid === process.getuid() && s.nlink === 1 &&
      !(s.mode & 0o022) && (!privateFile || (s.mode & 0o777) === 0o600) && s.size > 0 && s.size <= maximum && fs.realpathSync(file) === file);
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); need(stamp(fs.fstatSync(fd)) === stamp(s));
    const item = { file, fd, stamp: stamp(s), size: s.size }; this.files.push(item); return item;
  }
  hash(item) {
    const hash = createHash('sha256'); const block = Buffer.alloc(1048576); let at = 0;
    for (;;) { const count = fs.readSync(item.fd, block, 0, block.length, at); if (!count) break; at += count; need(at <= item.size); hash.update(block.subarray(0, count)); }
    need(at === item.size); this.stable(); return hash.digest('hex');
  }
  small(item) { need(item.size <= 65536); const bytes = fs.readFileSync(item.fd); need(bytes.length === item.size); this.stable(); return bytes; }
  stable() {
    for (const item of this.files) need(stamp(fs.fstatSync(item.fd)) === item.stamp && stamp(fs.lstatSync(item.file)) === item.stamp && fs.realpathSync(item.file) === item.file);
    for (const item of this.directories) { const a = fs.lstatSync(item.file); const b = fs.fstatSync(item.fd);
      need(a.dev === item.dev && a.ino === item.ino && a.uid === item.uid && a.mode === item.mode && a.isDirectory() &&
        b.dev === item.dev && b.ino === item.ino && fs.realpathSync(item.file) === item.file); }
  }
  close() { for (const item of [...this.files, ...this.directories]) fs.closeSync(item.fd); }
  sync(file) { const item = this.directories.find(row => row.file === file); need(item); this.stable(); fs.fsyncSync(item.fd); }
}
function native(executable, args, timeout = 30000) {
  const raw = execFileSync(executable, args, { stdio: ['ignore', 'pipe', 'pipe'], timeout, maxBuffer: 65536 }); return raw.toString().trim();
}
// Reuse the existing compiled-code binding, not a timestamp-dependent signed hash.
// A valid historical publisher signature alone cannot admit the old argc5 relay.
function compiledHelperCode(bytes, codePrefixSha256) {
  need(typeof codePrefixSha256 === 'string' && /^[a-f0-9]{64}$/.test(codePrefixSha256));
  need(bytes.length >= 32 && bytes.length <= 1048576 && bytes.readUInt32LE(0) === 0xfeedfacf &&
    bytes.readUInt32LE(4) === 16777228 && bytes.readUInt32LE(8) === 0 && bytes.readUInt32LE(12) === 2);
  const count = bytes.readUInt32LE(16); const length = bytes.readUInt32LE(20);
  need(count > 0 && count <= 128 && 32 + length <= bytes.length);
  const normalized = Buffer.from(bytes); let at = 32; let signature; let linkedit = false;
  try {
    for (let index = 0; index < count; index++) {
      need(at + 8 <= 32 + length); const command = bytes.readUInt32LE(at); const size = bytes.readUInt32LE(at + 4);
      need(size >= 8 && size % 8 === 0 && at + size <= 32 + length);
      if (command === 0x1d) {
        need(signature === undefined && size === 16); signature = bytes.readUInt32LE(at + 8);
        need(signature >= 32 + length && signature + bytes.readUInt32LE(at + 12) === bytes.length);
        normalized.writeUInt32LE(0, at + 12);
      }
      if (command === 0x19 && bytes.subarray(at + 8, at + 24).equals(Buffer.from('__LINKEDIT\0\0\0\0\0\0'))) {
        need(!linkedit && size === 72); linkedit = true;
        normalized.writeBigUInt64LE(0n, at + 32); normalized.writeBigUInt64LE(0n, at + 48);
      }
      at += size;
    }
    need(at === 32 + length && signature !== undefined && linkedit &&
      sha(normalized.subarray(0, signature)) === codePrefixSha256);
  } finally { normalized.fill(0); }
}
function signedCompiledHelper(file, codePrefixSha256) {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const bytes = Buffer.alloc(1048577);
    try {
      const before = fs.fstatSync(fd); need(before.isFile() && before.nlink === 1 && before.size > 0 && before.size <= 1048576);
      let at = 0; let count;
      while (at < bytes.length && (count = fs.readSync(fd, bytes, at, bytes.length - at, at)) > 0) at += count;
      need(at === before.size && stamp(fs.fstatSync(fd)) === stamp(before) && stamp(fs.lstatSync(file)) === stamp(before));
      compiledHelperCode(bytes.subarray(0, at), codePrefixSha256);
    } finally { bytes.fill(0); fs.closeSync(fd); }
}
function signedHelper(file, noEntitlements = false) {
  if (path.basename(file) === 'customer-tart-channel') {
    signedCompiledHelper(file, desktopSigningSchema.$defs.compileBindings.properties['customer-tart-channel'].properties.codePrefixSha256.const);
    noEntitlements = true;
  }
  signedPublisherHelper(file, noEntitlements);
}
function signedCurrentLifetimeHelper(file) {
  need(path.basename(file) === 'customer-tart-lifetime');
  const binding = require('./identify-recovery/build-input.schema.json').$defs.currentLifetimeCompileBinding.const;
  need(binding !== null); // An uncompiled/unreviewed current guardian never admits.
  signedCompiledHelper(file, binding.codePrefixSha256); signedPublisherHelper(file, true);
}
function signedCurrentArchiveCloneHelper(file) {
  need(path.basename(file) === 'customer-tart-channel');
  const binding = require('./archive-clone-channel-compile.schema.json').$defs.currentCompileBinding.const;
  need(binding?.nativeCloneCapability === 'native-local-archive-clone-v1' && binding.entitlementsAbsent === true);
  signedCompiledHelper(file, binding.codePrefixSha256); signedPublisherHelper(file, true);
}
function signedRestoreHelper(file, record) {
  validate(record, restoreSchema, 0, restoreSchema); need(path.basename(file) === 'customer-restore-image');
  signedCompiledHelper(file, record.codePrefixSha256); signedPublisherHelper(file);
  const plist = execFileSync('/usr/bin/codesign', ['--display', '--entitlements', ':-', file],
    { stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000, maxBuffer: 65536 });
  const entitlements = parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'],
    { input: plist, stdio: ['pipe', 'pipe', 'pipe'], timeout: 15000, maxBuffer: 65536 }).toString('utf8'));
  need(Object.keys(entitlements).join(',') === 'com.apple.security.virtualization' && entitlements['com.apple.security.virtualization'] === true);
}
// Read-only historical app admission; current package helpers use signedHelper.
function signedPublisherHelper(file, noEntitlements = false) {
  native('/usr/bin/codesign', ['--verify', '--strict', '--all-architectures', '-R', publisher, file]);
  need(native('/usr/bin/lipo', ['-archs', file]) === 'arm64');
  const details = require('node:child_process').spawnSync('/usr/bin/codesign', ['-dv', '--verbose=4', file],
    { stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000, maxBuffer: 65536 });
  need(!details.error && details.status === 0);
  need(hasHardenedCodeDirectory(details.stderr.toString()));
  if (noEntitlements) {
    const entitlements = execFileSync('/usr/bin/codesign', ['-d', '--entitlements', ':-', file],
      { stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000, maxBuffer: 65536 });
    // Fixed public signature metadata only, never a keychain or credential input.
    execFileSync('/usr/bin/python3', ['-I', '-S', '-c',
      'import plistlib,sys; data=sys.stdin.buffer.read(65537); sys.exit(0 if len(data)<=65536 and (not data or plistlib.loads(data)=={}) else 1)'],
      { input: entitlements, stdio: ['pipe', 'pipe', 'pipe'], timeout: 30000, maxBuffer: 1024 });
  }
}
// Closed build-only consumers supply checked-in schemas; no runtime admission API.
module.exports = { need, reject, sha, parse, validate, buildInput, materialInput, result, Custody, native, signedHelper, signedCurrentLifetimeHelper, signedCurrentArchiveCloneHelper, signedRestoreHelper, signedPublisherHelper, publisher };
