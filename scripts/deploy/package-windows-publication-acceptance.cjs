'use strict';
// Read-only policy admission. No producer, credential, signature or public-write authority.
const fs = require('node:fs');
const path = require('node:path');
const files = require('./package-receipt-files.cjs');
const { fields, assetNames } = require('./github-package-contract.cjs');
const { validateBuild } = require('./package-build-receipt.cjs');
const schema = require('./package-windows-publication-acceptance.schema.json');
const continuousSchema = require('./package-windows-publication-policy.schema.json');
const nativeBindingSchema = require('./package-cd-windows-native-input.schema.json').$defs.buildBinding;
const { need } = files;
const denied = 'Exact private Windows publication acceptance required';
// A policy-shaped object is never consent. Only this module can mint a live
// capability after holding the original private decision, receipt and assets.
const publicationCapabilities = new WeakMap();
function publicationEvidence(capability, context) {
  const held = publicationCapabilities.get(capability);
  need(held && context && Object.keys(context).length === Object.keys(held.context).length &&
    Object.keys(held.context).every(key => context[key] === held.context[key]), denied);
  return held;
}
function publicationPolicy(capability, context, token) {
  publicationEvidence(capability, context).verify(token);
  return schema.properties.windowsSigningPolicy.const;
}
function collectPublicationEvidence(capability, context, token) {
  publicationEvidence(capability, context).collect(token);
}
const directoryStamp = stat => [stat.dev, stat.ino, stat.uid, stat.gid, stat.mode].map(String).join(':');
const sameAssets = (left, right) => left.length === right.length && left.every((row, i) =>
  row.name === right[i].name && row.size === right[i].size && row.sha256 === right[i].sha256);

function parsePrivateJson(bytes) {
  const text = bytes.toString('utf8');
  need(Buffer.from(text).equals(bytes), denied);
  const value = JSON.parse(text);
  // JSON.parse discards duplicate keys. Reject them before interpreting a policy
  // record or build receipt, including escaped spellings and nested asset rows.
  const tokens = text.match(/"(?:[^"\\]|\\.)*"|[{}\[\]:,]/g) || [];
  const stack = [];
  for (const token of tokens) {
    if (token === '{') stack.push({ object: true, nextKey: true, keys: new Set() });
    else if (token === '[') stack.push({ object: false });
    else if (token === '}' || token === ']') stack.pop();
    else if (token === ',') { if (stack.at(-1)?.object) stack.at(-1).nextKey = true; }
    else if (token.startsWith('"') && stack.at(-1)?.object && stack.at(-1).nextKey) {
      const owner = stack.at(-1), key = JSON.parse(token);
      need(!owner.keys.has(key), denied); owner.keys.add(key); owner.nextKey = false;
    }
  }
  return value;
}

function privateSnapshot(file, held, optional = false) {
  const original = files.read(file);
  if (original === null && optional) return null;
  need(original, denied);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  const record = { file, original, fd }; held.push(record);
  need(files.hash(original.bytes) === original.sha256, denied);
  const stamp = s => [s.dev, s.ino, s.size, s.mode, s.uid, s.gid, s.nlink, s.mtimeNs, s.ctimeNs].map(String).join(':');
  record.assertUnchanged = token => {
    need(stamp(fs.fstatSync(fd, { bigint: true })) === original.stamp, denied);
    files.unchanged(file, original, token);
  };
  record.assertUnchanged();
  return record;
}

/** Explicit native-owner policy is required only when the immutable original
 * build says unsigned-build-only. Caller owns close() in
 * finally; native inspection, update metadata, gates and GitHub authority follow. */
async function admit(options) {
  need(process.platform === 'win32' && options && typeof options === 'object' && !Array.isArray(options) &&
    Object.keys(options).sort().join(',') === 'buildReceiptPath,channel,packageName,source,sourceRoot,version', denied);
  const { packageName, sourceRoot, source, version, channel, buildReceiptPath } = options;
  need(schema.properties.package.enum.includes(packageName) && schema.properties.channel.enum.includes(channel) &&
    typeof source === 'string' && new RegExp(schema.properties.sourceCommit.pattern).test(source) &&
    typeof version === 'string' && version.length <= schema.properties.version.maxLength && new RegExp(schema.properties.version.pattern).test(version), denied);
  files.directory(sourceRoot);
  const stateDirectory = path.join(sourceRoot, '.deploy-state');
  files.directory(stateDirectory, true);
  need(typeof buildReceiptPath==='string' && path.dirname(buildReceiptPath)===stateDirectory && [undefined,...(packageName==='desktop-app'?['dev','staging'].map(name=>require('../../packages/desktop-app/shared/desktop-environment.cjs').descriptor(name)):[])].some(environment=>require('./package-build-receipt.cjs').isStateFile(buildReceiptPath,sourceRoot,packageName,source,environment)), denied);
  let acceptancePath, continuousPath;
  const held = [], parents = []; let assets, closed = false;
  const parent = (file, privateOnly = false) => {
    files.directory(file, privateOnly);
    const expected = directoryStamp(fs.lstatSync(file, { bigint: true }));
    parents.push(() => { files.directory(file, privateOnly); need(directoryStamp(fs.lstatSync(file, { bigint: true })) === expected, denied); });
  };
  const close = () => {
    if (closed) return; closed = true; let failure;
    try { assets?.close(); } catch (error) { failure = error; }
    for (const item of held) try { fs.closeSync(item.fd); } catch (error) { failure ||= error; }
    if (failure) throw Error('Native Windows acceptance custody did not close');
  };
  try {
    parent(sourceRoot); parent(stateDirectory, true);
    const originalBuild = privateSnapshot(buildReceiptPath, held), built = parsePrivateJson(originalBuild.original.bytes);
    validateBuild(built, packageName, 'win');
    const scope=built.aglitDesktopEnvironment?.environment;
    // The receipt must be this build's own selector: the source-keyed Desktop
    // name for its exact source and environment, or the legacy name it replaced.
    need(require('./package-build-receipt.cjs').isStateFile(buildReceiptPath,sourceRoot,packageName,source,built.aglitDesktopEnvironment),denied);
    acceptancePath=path.join(stateDirectory,'windows-publication-acceptance-'+channel+(scope?'-'+scope:'')+'.json');
    continuousPath=path.join(stateDirectory,'windows-publication-policy'+(scope?'-'+scope:'')+'.json');
    need(built.windowsSigningPolicy === 'unsigned-build-only' && built.source === source && built.version === version, denied);
    // Read only the original producer's fixed reserved output shape, never an
    // arbitrary directory supplied by an acceptance record.
    const relative = path.relative(sourceRoot, built.directory).split(path.sep);
    const prefix = packageName === 'host-app' ? 'customer-' : 'github-build-';
    need(relative[0] === 'release' && relative.length === (packageName === 'host-app' ? 2 : 3) &&
      relative[1].startsWith(prefix) && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(relative[1].slice(prefix.length)) &&
      (packageName === 'host-app' || relative[2] === 'artifacts'), denied);
    for (let i = 1; i <= relative.length; i++) parent(path.join(sourceRoot, ...relative.slice(0, i)));
    const expectedNames = assetNames(version, 'win', packageName,built.aglitDesktopEnvironment);
    const continuousFile = privateSnapshot(continuousPath, held, true);
    let continuous;
    if (continuousFile) {
      // Validate an existing standing decision even when this channel still
      // requires an exact candidate approval.

      try { continuous = parsePrivateJson(continuousFile.original.bytes); } catch { throw Error(denied); }
      need(fields(continuous, continuousSchema) && continuous.package === packageName && continuous.sourceRoot === sourceRoot &&
        JSON.stringify(continuous.aglitDesktopEnvironment) === JSON.stringify(built.aglitDesktopEnvironment) &&
        new Set(continuous.channels).size === continuous.channels.length, denied);
    }
    if (continuous?.channels.includes(channel)) {
      // The producer seal binds this receipt to the approved standing inputs.
      const bindingPath = path.join(stateDirectory, 'windows-native-inputs-' + originalBuild.original.sha256 + '.json');
      const bindingFile = privateSnapshot(bindingPath, held);
      let binding;
      try { binding = parsePrivateJson(bindingFile.original.bytes); } catch { throw Error(denied); }
      need(fields(binding, nativeBindingSchema) && binding.package === packageName && binding.sourceCommit === source &&
        binding.buildReceiptSha256 === originalBuild.original.sha256 && binding.nativeBuildInputSha256 === continuous.nativeBuildInputSha256, denied);
    } else {
      if (!continuousFile) parents.push(() => { need(files.read(continuousPath) === null, denied); });
      const approvalFile = privateSnapshot(acceptancePath, held), approval = parsePrivateJson(approvalFile.original.bytes);
      need(fields(approval, schema) && approval.package === packageName && approval.sourceCommit === source && approval.version === version &&
        JSON.stringify(approval.aglitDesktopEnvironment)===JSON.stringify(built.aglitDesktopEnvironment) && approval.channel === channel && approval.buildReceiptSha256 === originalBuild.original.sha256 &&
        sameAssets(approval.assets, built.assets), denied);
      need(JSON.stringify(approval.assets.map(row => row.name)) === JSON.stringify(expectedNames), denied);
    }
    assets = await files.holdAssets(built.directory, expectedNames, (packageName === 'host-app' ? 32 : 8) * 1024 ** 3);
    need(sameAssets(assets.assets, built.assets), denied);
    const verify = token => {
      need(!closed, denied);
      for (const assert of parents) assert();
      for (const item of held) item.assertUnchanged(token);
      assets.assertUnchanged();
    };
    const collect = token => { need(!closed, denied); for (const item of held) files.collectPrivateAssertion(token, item.file, item.original); };
    verify();
    const capability = Object.freeze({ policy: schema.properties.windowsSigningPolicy.const, verify, close });
    publicationCapabilities.set(capability, { context: Object.freeze({ ...options }), verify, collect });
    return capability;
  } catch (error) { close(); throw error; }
}
module.exports = { admit, publicationPolicy, collectPublicationEvidence };
