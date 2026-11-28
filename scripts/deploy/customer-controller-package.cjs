"use strict";
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const schema = require('./customer-controller-package.schema.json');
const { assertPublicHostBytes } = require('./host-release-privacy.cjs');
const files = schema.properties.files.items.properties.path.enum;
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const stamp = st => [st.dev,st.ino,st.size,st.mtimeMs,st.ctimeMs,st.uid,st.mode,st.nlink].join(':');
function record(value, names) { if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join(',') !== [...names].sort().join(',')) throw Error('Closed controller build input required'); }
function read(file, maximum=33554432) {
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try { const st=fs.fstatSync(fd); if(!st.isFile()||st.nlink!==1||st.size<1||st.size>maximum||fs.realpathSync(file)!==file)throw Error('Canonical controller build file required');
  const bytes=fs.readFileSync(fd);if(stamp(fs.fstatSync(fd))!==stamp(st)||stamp(fs.lstatSync(file))!==stamp(st))throw Error('Controller build file changed');return bytes;
 } finally {fs.closeSync(fd);}
}
function parse(value) {
 record(value,[...schema.required,...(Object.hasOwn(value??{},'windowsProfileAcl')?['windowsProfileAcl']:[])]);
 if(value.kind!==schema.properties.kind.const||! /^[a-f0-9]{40}$/.test(value.sourceCommit)||! /^\d+\.\d+\.\d+$/.test(value.version)||!Array.isArray(value.files)||value.files.length!==files.length||!Array.isArray(value.sourceInputs)||value.sourceInputs.length<1||value.sourceInputs.length>2000)throw Error('Controller source and fixed build closure required');
 const seen=new Set();for(const row of value.files){record(row,['path','bytes','sha256']);if(!files.includes(row.path)||seen.has(row.path)||!Number.isSafeInteger(row.bytes)||row.bytes<1||row.bytes>33554432||! /^[a-f0-9]{64}$/.test(row.sha256))throw Error('Controller file pin required');seen.add(row.path);}
 const sources=new Set();for(const row of value.sourceInputs){record(row,['path','sha256']);if(typeof row.path!=='string'||row.path.length>512||row.path.startsWith('/')||row.path.split('/').some(x=>!x||x==='.'||x==='..')||/[\x00-\x1f\x7f]/.test(row.path)||sources.has(row.path)||! /^[a-f0-9]{64}$/.test(row.sha256))throw Error('Actual compiler input pin required');sources.add(row.path);}
 if(Object.hasOwn(value,'windowsProfileAcl')){const row=value.windowsProfileAcl;record(row,['path','bytes','sha256']);
  if(row.path!=='windows-profile-acl.node'||!Number.isSafeInteger(row.bytes)||row.bytes<1||row.bytes>4194304||! /^[a-f0-9]{64}$/.test(row.sha256)||!['desktop-app','host-app'].some(packageName=>sources.has('packages/'+packageName+'/native/windows-profile-acl.cpp')&&sources.has('packages/'+packageName+'/scripts/build-windows-profile-acl.cjs')))throw Error('Source-bound native profile ACL binding required');}
 return value;
}
function admit(manifestPath, source, repo) {
 if(typeof manifestPath!=='string'||!path.isAbsolute(manifestPath)||path.resolve(manifestPath)!==manifestPath)throw Error('Absolute controller build manifest required');
 const manifestBytes=read(manifestPath,1048576),manifest=parse(JSON.parse(manifestBytes));
 if(manifest.sourceCommit!==source)throw Error('Controller build source differs');
 const parent=path.dirname(manifestPath),app=path.join(parent,'app');
 for(const dir of [parent,app]){const st=fs.lstatSync(dir);if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid?.()||(st.mode&0o077)||fs.realpathSync(dir)!==dir)throw Error('Private isolated controller build required');}
 const git=(args)=>execFileSync('git',['-C',repo,...args],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();
 const assertSource=()=>{if(git(['rev-parse','HEAD'])!==source||git(['status','--porcelain','--untracked-files=no']))throw Error('Frozen clean controller source required');};
 assertSource();
 for(const row of manifest.sourceInputs){if(row.path.includes('node_modules/')){if(hash(read(path.join(repo,row.path)))!==row.sha256)throw Error('Compiler dependency bytes changed');continue;}
  const expected=execFileSync('git',['-C',repo,'show',source+':'+row.path],{stdio:['ignore','pipe','ignore'],maxBuffer:33554432});
  if(hash(expected)!==row.sha256||hash(read(path.join(repo,row.path)))!==row.sha256)throw Error('Compiler source differs from frozen Git');}
 const packageJson=JSON.parse(read(path.join(app,'package.json'),16384));
 record(packageJson,['name','version','main','private','dependencies']);
 if(packageJson.name!=='aglit-host-app'||packageJson.version!==manifest.version||packageJson.main!=='controller/main.cjs'||packageJson.private!==true||!packageJson.dependencies||Object.keys(packageJson.dependencies).length)throw Error('Thin controller package entry required');
 const verify=()=>{assertSource();if(!read(manifestPath,1048576).equals(manifestBytes))throw Error('Controller manifest changed');
  const actual=[];const visit=(dir,prefix='')=>{for(const entry of fs.readdirSync(dir,{withFileTypes:true})){const name=prefix+entry.name,full=path.join(dir,entry.name);if(entry.isSymbolicLink())throw Error('Controller build contains a link');if(entry.isDirectory())visit(full,name+'/');else if(entry.isFile())actual.push(name);else throw Error('Controller build contains special files');}};visit(app);
  if(actual.sort().join(',')!==[...files].sort().join(','))throw Error('Controller build contains unadmitted runtime assets');
  for(const row of manifest.files){const bytes=read(path.join(app,row.path));if(bytes.length!==row.bytes||hash(bytes)!==row.sha256)throw Error('Actual controller build bytes differ');assertPublicHostBytes(bytes);}
 };
 verify();return Object.freeze({manifest,app,verify,assertSource});
}
function verifyAsar(archive, admitted, asar) {
 const entries=asar.listPackage(archive).map(x=>x.replace(/^\//,'')).filter(x=>!['controller','renderer'].includes(x)).sort();
 if(entries.join(',')!==[...files].sort().join(','))throw Error('Packaged controller ASAR contains unadmitted files');
 for(const row of admitted.manifest.files){const stat=asar.statFile(archive,row.path);if(stat.link||stat.unpacked)throw Error('Controller code must remain in the signed ASAR');const bytes=asar.extractFile(archive,row.path);if(bytes.length!==row.bytes||hash(bytes)!==row.sha256)throw Error('Packaged controller code differs');assertPublicHostBytes(bytes);}
}
module.exports={parse,admit,verifyAsar,read,hash};
