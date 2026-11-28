'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const schema = require('./customer-mac-factory-bundle.schema.json');
const publisher = '=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343" and certificate leaf[subject.CN] = "Developer ID Application: Aglit AI, Inc. (8DVJD3J343)"';
const rows = Object.freeze([
  ['customer-mac-factory.json', 'catalogSha256', 'catalogBytes'],
  ['customer-tart-channel', 'transportHelperSha256', 'transportHelperBytes'],
  ['customer-mac-vnc-client', 'vncHelperSha256', 'vncHelperBytes'],
  ['customer-guest-desktop-observer', 'observerSha256', 'observerBytes'],
  ['customer-tart-lifetime', 'lifetimeHelperSha256', 'lifetimeHelperBytes'],
]);
// These authored wire/checkpoint contracts are the compatibility boundary, not
// the unrelated host UI/backend revision. No generated/native proof is inferred.
const protocolFiles=Object.freeze([
  ['customer-mac-factory-consumer.schema.json', 'electron'],
  ['customer-mac-factory-runtime-handoff.schema.json', 'electron'],
  ['customer-tart-bootstrap-transport.schema.json', 'electron'],
  ['customer-tart-lifetime.schema.json', 'electron'],
  ['customer-mac-desktop-continuation.schema.json', 'controller-support'],
  ['customer-mac-desktop-continuation-v3.schema.json', 'controller-support'],
  ['customer-mac-factory-consumer-v3.schema.json', 'controller-support'],
  ['customer-mac-factory-recovery.schema.json', 'controller-support'],
]);
const denied = () => new Error('Qualified Mac factory catalog and signed native package resources required');
const stamp = s => [s.dev,s.ino,s.uid,s.gid,s.mode,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');
function hasHardenedCodeDirectory(display) {
  if (typeof display !== 'string') return false;
  const lines = display.split(/\r?\n/).filter(line => line.startsWith('CodeDirectory '));
  if (lines.length !== 1 || [...lines[0].matchAll(/\bflags=/g)].length !== 1) return false;
  const flags = /\bflags=0x([0-9a-f]{1,8})(?:\(|\s|$)/i.exec(lines[0]);
  return Boolean(flags && (parseInt(flags[1],16) & 0x10000) !== 0);
}
function directory(file) {
  const s = fs.lstatSync(file);
  if (!s.isDirectory() || s.isSymbolicLink() || s.uid !== process.getuid?.() ||
      (s.mode & 0o022) || fs.realpathSync(file) !== file) throw denied();
}
function read(file, expectedBytes, expectedSha256) {
  directory(path.dirname(file));
  const named = fs.lstatSync(file);
  if (!named.isFile() || named.isSymbolicLink() || named.nlink !== 1 || named.uid !== process.getuid?.() ||
      (named.mode & 0o022) || named.size !== expectedBytes || fs.realpathSync(file) !== file) throw denied();
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    if (stamp(fs.fstatSync(fd)) !== stamp(named)) throw denied();
    const bytes = Buffer.alloc(expectedBytes + 1); let at = 0;
    while (at < bytes.length) { const n = fs.readSync(fd,bytes,at,bytes.length-at,at); if (!n) break; at += n; }
    const content = bytes.subarray(0,at);
    if (at !== expectedBytes || (expectedSha256 !== undefined &&
        createHash('sha256').update(content).digest('hex') !== expectedSha256) ||
        stamp(fs.fstatSync(fd)) !== stamp(named) || stamp(fs.lstatSync(file)) !== stamp(named)) throw denied();
    return content;
  } finally { fs.closeSync(fd); }
}
function nativeHelper(file) {
  const verify = spawnSync('/usr/bin/codesign', ['--verify','--strict','--all-architectures','-R',publisher,file],
    { encoding: 'utf8', timeout: 15000, maxBuffer: 65536 });
  const display = spawnSync('/usr/bin/codesign', ['-dv','--verbose=4',file],
    { encoding: 'utf8', timeout: 15000, maxBuffer: 65536 });
  const arch = spawnSync('/usr/bin/lipo', ['-archs',file],
    { encoding: 'utf8', timeout: 15000, maxBuffer: 1024 });
  if (verify.error || verify.status !== 0 || display.error || display.status !== 0 ||
      arch.error || arch.status !== 0 || arch.stdout.trim() !== 'arm64' ||
      !hasHardenedCodeDirectory(display.stderr)) throw denied();
}
function admitFactoryHostCompatibility(factorySourceCommit,hostSourceCommit){
  if(![factorySourceCommit,hostSourceCommit].every(value=>typeof value==='string'&&/^[a-f0-9]{40}$/.test(value)))throw denied();
  if(factorySourceCommit===hostSourceCommit)return()=>{};
  const root=path.resolve(__dirname,'../..');
  const git=args=>{
    const result=spawnSync('/usr/bin/git',['--no-optional-locks','-c','core.hooksPath=/dev/null','-C',root,...args],
      {encoding:null,timeout:30000,maxBuffer:1048576,stdio:['ignore','pipe','ignore'],
       env:{...process.env,GIT_NO_REPLACE_OBJECTS:'1',GIT_GRAFT_FILE:'/dev/null',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_SYSTEM:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'}});
    if(result.error||result.signal||result.status!==0)throw denied();return result.stdout;
  };
  if(git(['rev-parse','HEAD']).toString('utf8').trim()!==hostSourceCommit||git(['cat-file','-t',factorySourceCommit]).toString('utf8').trim()!=='commit')throw denied();
  git(['merge-base','--is-ancestor',factorySourceCommit,hostSourceCommit]);
  const desktopLayout=commit=>{
    const marker='packages/desktop-app/controller-support/mac-factory-contract-layout.json';
    const row=git(['ls-tree',commit,'--',marker]).toString('utf8').trim();
    if(!row)return false;
    if(!/^100644 blob [a-f0-9]{40}\t/.test(row))throw denied();
    return true;
  };
  const currentDesktop=desktopLayout(hostSourceCommit),originalDesktop=desktopLayout(factorySourceCommit);
  const contracts=protocolFiles.map(([name,directory])=>{
    const desktopPath='packages/desktop-app/'+directory+'/'+name;
    const archivedPath='packages/host-app/electron/'+name;
    const relative=currentDesktop?desktopPath:archivedPath;
    const originalPath=originalDesktop?desktopPath:archivedPath;
    const current=git(['show',hostSourceCommit+':'+relative]),original=git(['show',factorySourceCommit+':'+originalPath]);
    if(current.length<1||current.length>262144||!current.equals(original))throw denied();
    return{file:path.join(root,relative),bytes:current.length,sha256:createHash('sha256').update(current).digest('hex')};
  });
  const assertSource=()=>{
    if(git(['rev-parse','HEAD']).toString('utf8').trim()!==hostSourceCommit)throw denied();
    for(const item of contracts)read(item.file,item.bytes,item.sha256);
  };
  assertSource();return assertSource;
}
function admitCustomerMacFactoryBundle(manifestPath, sourceCommit, parsers) {
  if (process.platform !== 'darwin' || process.arch !== 'arm64' || typeof manifestPath !== 'string' ||
      !path.isAbsolute(manifestPath) || /[\0\r\n]/.test(manifestPath) || path.basename(manifestPath) !== 'customer-mac-factory-bundle.json' ||
      typeof parsers?.parseFactoryJson !== 'function' || typeof parsers?.parseCustomerMacFactoryCatalog !== 'function') throw denied();
  const size = fs.lstatSync(manifestPath).size;
  if (size < 1 || size > 65536) throw denied();
  const manifestBytes = read(manifestPath, size);
  const manifest = parsers.parseFactoryJson(manifestBytes.toString('utf8'));
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) ||
      Object.keys(manifest).length !== schema.required.length || schema.required.some(key => !Object.hasOwn(manifest,key))) throw denied();
  for (const [key,rule] of Object.entries(schema.properties)) {
    const value = manifest[key];
    if ((Object.hasOwn(rule,'const') && value !== rule.const) ||
        (rule.type === 'string' && (typeof value !== 'string' || !new RegExp(rule.pattern).test(value))) ||
        (rule.type === 'integer' && (!Number.isSafeInteger(value) || value < rule.minimum || value > rule.maximum))) throw denied();
  }
  const assertCompatibility=admitFactoryHostCompatibility(manifest.sourceCommit,sourceCommit);
  const parent = path.dirname(manifestPath);
  const snapshots = rows.map(([leaf,digest,bytes]) => ({
    from: path.join(parent,leaf), to: leaf, bytes: manifest[bytes], sha256: manifest[digest],
  }));
  const catalogBytes = read(snapshots[0].from,snapshots[0].bytes,snapshots[0].sha256);
  const catalog = parsers.parseCustomerMacFactoryCatalog(catalogBytes.toString('utf8'));
  if (catalog.transportHelperSha256 !== manifest.transportHelperSha256 ||
      catalog.desktopPayload.vncHelperSha256 !== manifest.vncHelperSha256 ||
      catalog.desktopPayload.observerSha256 !== manifest.observerSha256 ||
      catalog.desktopPayload.observerBytes !== manifest.observerBytes ||
      !catalog.lifetimeHelper || catalog.lifetimeHelper.sha256 !== manifest.lifetimeHelperSha256 ||
      catalog.lifetimeHelper.bytes !== manifest.lifetimeHelperBytes) throw denied();
  const assertSource = () => {
    assertCompatibility();
    if (!read(manifestPath,manifestBytes.length).equals(manifestBytes)) throw denied();
    for (const row of snapshots) { read(row.from,row.bytes,row.sha256); if (row.to !== rows[0][0]) nativeHelper(row.from); }
  };
  assertSource();
  return Object.freeze({
    resources: Object.freeze(snapshots.map(({from,to}) => Object.freeze({from,to}))),
    assertSource,
    signingIgnore(resources, originalIgnore) {
      if (typeof resources !== 'string' || !path.isAbsolute(resources) || /[\0\r\n]/.test(resources)) throw denied();
      const patterns = originalIgnore == null || originalIgnore === '' ? [] : Array.isArray(originalIgnore) ? originalIgnore : [originalIgnore];
      const inherited = patterns.map(pattern => {
        if (typeof pattern === 'function') return pattern;
        if (typeof pattern === 'string') {
          const expression = new RegExp(pattern);
          return file => expression.test(file);
        }
        if (pattern instanceof RegExp) {
          const expression = new RegExp(pattern.source, pattern.flags);
          return file => { expression.lastIndex = 0; return expression.test(file); };
        }
        throw denied();
      });
      const helpers = new Set(snapshots.slice(1).map(row => path.join(resources,row.to)));
      // Pass one function: osx-sign 1.3.3's option normalizer drops array ignores.
      // These four resources already carry the admitted publisher signature;
      // their exact signed bytes are part of the installed catalog's contract.
      return file => helpers.has(path.resolve(file)) || inherited.some(matches => matches(file));
    },
    verifyCopied(resources) {
      for (const row of snapshots) {
        const file = path.join(resources,row.to); read(file,row.bytes,row.sha256);
        if (row.to !== rows[0][0]) nativeHelper(file);
      }
    },
  });
}
module.exports = { admitCustomerMacFactoryBundle, admitFactoryHostCompatibility, hasHardenedCodeDirectory, customerMacPublisherRequirement: publisher };
