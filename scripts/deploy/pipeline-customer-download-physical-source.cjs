'use strict';
// A bounded Git-object proof, never a claimed source digest or a callback.
// The exact runtime closure is deliberately fixed here. No dependency install,
// checkout, network fetch or arbitrary source path is performed on the host.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const SOURCE_FILES=Object.freeze([
 'packages/desktop-app/electron/customer-mac-factory-consumer.schema.json',
 'packages/host-app/electron/customer-mac-desktop-continuation-v3.schema.json',
 'packages/host-app/electron/customer-mac-factory-consumer-v3.schema.json',
 'packages/host-setup-shared/src/contracts/customer-download-native-acceptance.cjs',
 'packages/host-setup-shared/src/contracts/customer-download-native-acceptance.schema.json',
 'packages/host-setup-shared/src/contracts/customer-qualification-maintenance.schema.json',
 'packages/host-setup-shared/src/native/customer-download-maintenance.cjs',
 'packages/host-setup-shared/src/native/customer-download-process.cjs',
 'scripts/deploy/customer-controller-entry.schema.json',
 'scripts/deploy/customer-controller-entry-v2.schema.json',
 'scripts/deploy/customer-download-factory-dependency.cjs',
 'scripts/deploy/customer-installer-manifest.schema.json',
 'scripts/deploy/customer-installer-windows-manifest.schema.json',
 'scripts/deploy/customer-mac-factory-bundle.cjs',
 'scripts/deploy/customer-mac-factory-bundle.schema.json',
 'scripts/deploy/customer-mac-vendor-bootstrap.cjs',
 'scripts/deploy/customer-mac-factory-checkpoint.cjs',
 'scripts/deploy/customer-mac-factory-publication-input.schema.json',
 'scripts/deploy/customer-qualification-maintenance-mac.py',
 'scripts/deploy/original-package-physical.cjs',
 'scripts/deploy/original-package-physical.schema.json',
 'scripts/deploy/windows-release-inspector.cjs',
 'scripts/deploy/github-package-contract.cjs',
 'scripts/deploy/github-package-release.schema.json',
 'scripts/deploy/pipeline-customer-download-acceptance.cjs',
 'scripts/deploy/pipeline-customer-download-physical-runtime-pins.json',
 'scripts/deploy/pipeline-customer-download-physical-runtime.schema.json',
 'scripts/deploy/pipeline-customer-download-physical-source.cjs',
 'scripts/deploy/pipeline-customer-download-physical.cjs',
 'scripts/deploy/scan-github-release.py',
 'scripts/deploy/public_icns_provenance.py',
 'scripts/deploy/public_tray_resource_provenance.py',
 'packages/desktop-app/resources/assets/icons/aglit-trayTemplate@2x.png',
 'assets/icons/icon.icns',
 'scripts/deploy/public_portable_git_source_ranges.py',
 'scripts/deploy/public-portable-git-source-ranges.json',
 'scripts/deploy/public-portable-git-source-ranges.schema.json',
 'scripts/deploy/public_codex_macos_provenance.py',
 'scripts/deploy/public-codex-macos-provenance.json',
 'scripts/deploy/public-codex-macos-provenance.schema.json',
 'scripts/deploy/public_sdk_provenance.py',
 'scripts/deploy/public-sdk-provenance.json',
 'scripts/vm/mac/customer-desktop-signing.schema.json',
 'scripts/vm/mac/customer-vendor-bootstrap.schema.json',
 'scripts/vm/mac/customer-vendor-consumer.schema.json',
 'scripts/vm/mac/customer-vendor-bootstrap-native.swift',
 'scripts/vm/mac/customer-vendor-bootstrap.swift',
 'scripts/vm/mac/customer-factory-qualification/build-contract.cjs',
 'scripts/vm/mac/customer-factory-qualification/build-input.schema.json',
 'scripts/vm/mac/customer-factory-qualification/identify-recovery/build-input.schema.json',
 'scripts/vm/mac/customer-factory-qualification/input-shared-admin-v1.schema.json',
 'scripts/vm/mac/customer-factory-qualification/input.schema.json',
]);
const BASE='/Users/allen/.aglit-ai/pipeline/customer-download-physical';
const need=value=>{if(!value)throw Error('Exact original physical qualification source required');};
const digest=(type,bytes)=>crypto.createHash('sha1').update(type+' '+bytes.length+'\0').update(bytes).digest('hex');
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const closed=(v,keys)=>need(v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===keys.slice().sort().join(','));
const stamp=s=>[s.dev,s.ino,s.nlink,s.size,s.uid,s.mode,s.mtimeMs,s.ctimeMs].join(':');
const holders=new Map();
function object(type,oid,bytes){need(['commit','tree'].includes(type)&&/^[a-f0-9]{40}$/.test(oid)&&bytes.length>0&&bytes.length<=1048576&&digest(type,bytes)===oid);return{type,oid,bytes:bytes.toString('base64')};}
function treeRows(bytes){
 const rows=new Map();let at=0;
 while(at<bytes.length){
  const space=bytes.indexOf(32,at),zero=bytes.indexOf(0,space+1);need(space>at&&zero>space+1&&zero+21<=bytes.length);
  const mode=bytes.subarray(at,space).toString('ascii'),name=bytes.subarray(space+1,zero).toString('utf8');
  need(/^[0-7]{5,6}$/.test(mode)&&name.length>0&&!/[\0/\ufffd]/.test(name)&&!rows.has(name));
  rows.set(name,{mode,oid:bytes.subarray(zero+1,zero+21).toString('hex')});at=zero+21;
 }need(at===bytes.length);return rows;
}
function parseCapsule(value,commit,tree){
 closed(value,['version','kind','sourceCommit','sourceTree','objects','files']);
 need(value.version===1&&value.kind==='aglit-physical-customer-source-v1'&&value.sourceCommit===commit&&value.sourceTree===tree&&/^[a-f0-9]{40}$/.test(commit)&&/^[a-f0-9]{40}$/.test(tree));
 need(Array.isArray(value.objects)&&value.objects.length>0&&value.objects.length<=64&&Array.isArray(value.files)&&value.files.length===SOURCE_FILES.length);
 const objects=new Map();for(const entry of value.objects){closed(entry,['type','oid','bytes']);need(typeof entry.bytes==='string'&&entry.bytes.length<=1398104&&/^[A-Za-z0-9+/]*={0,2}$/.test(entry.bytes));const bytes=Buffer.from(entry.bytes,'base64');need(bytes.toString('base64')===entry.bytes);object(entry.type,entry.oid,bytes);need(!objects.has(entry.oid));objects.set(entry.oid,{...entry,raw:bytes});}
 const root=objects.get(commit);need(root?.type==='commit'&&root.raw.subarray(0,46).toString('ascii')==='tree '+tree+'\n');
 const visited=new Set([commit]),rows=new Map();
 for(const entry of value.files){
  closed(entry,['path','gitBlob','sha256','size']);need(SOURCE_FILES.includes(entry.path)&&!rows.has(entry.path)&&/^[a-f0-9]{40}$/.test(entry.gitBlob)&&/^[a-f0-9]{64}$/.test(entry.sha256)&&Number.isSafeInteger(entry.size)&&entry.size>0&&entry.size<=2097152);
  let oid=tree;const parts=entry.path.split('/');
  for(let i=0;i<parts.length;i++){const parent=objects.get(oid);need(parent?.type==='tree');visited.add(oid);const child=treeRows(parent.raw).get(parts[i]);need(child);if(i===parts.length-1){need(['100644','100755'].includes(child.mode)&&child.oid===entry.gitBlob);}else{need(child.mode==='40000'||child.mode==='040000');oid=child.oid;}}
  rows.set(entry.path,entry);
 }need(SOURCE_FILES.every(name=>rows.has(name))&&visited.size===objects.size);return rows;
}
function prepareSource(root,commit,tree){
 const git=args=>execFileSync('/usr/bin/git',['--no-optional-locks','-c','core.hooksPath=/dev/null',...args],{cwd:root,maxBuffer:2097152,stdio:['ignore','pipe','ignore'],timeout:30000});
 const objects=new Map(),files=[],payload=[];
 const get=(type,oid)=>{if(!objects.has(oid)){const bytes=git(['cat-file',type,oid]);objects.set(oid,object(type,oid,bytes));}return Buffer.from(objects.get(oid).bytes,'base64');};
 get('commit',commit);
 for(const name of SOURCE_FILES){
  let oid=tree,blob;const parts=name.split('/');
  for(let i=0;i<parts.length;i++){const row=treeRows(get('tree',oid)).get(parts[i]);need(row);if(i===parts.length-1){need(['100644','100755'].includes(row.mode));blob=row.oid;}else{need(row.mode==='40000'||row.mode==='040000');oid=row.oid;}}
  const bytes=git(['cat-file','blob',blob]);need(bytes.length>0&&bytes.length<=2097152&&digest('blob',bytes)===blob);
  const file=path.join(root,name),before=fs.lstatSync(file);need(before.isFile()&&!before.isSymbolicLink()&&before.nlink===1&&fs.realpathSync(file)===file&&before.size===bytes.length&&sha(fs.readFileSync(file))===sha(bytes));
  files.push({path:name,gitBlob:blob,sha256:sha(bytes),size:bytes.length});payload.push({path:'source/'+name,bytes});
 }
 const maintenance=JSON.parse(payload.find(entry=>entry.path==='source/packages/host-setup-shared/src/contracts/customer-qualification-maintenance.schema.json').bytes);
 if(sha(payload.find(entry=>entry.path==='source/scripts/deploy/customer-qualification-maintenance-mac.py').bytes)!==maintenance['x-aglit-maintenance-helper-sources']?.mac)throw Error('Reviewed maintenance helper source pin differs');
 const capsule={version:1,kind:'aglit-physical-customer-source-v1',sourceCommit:commit,sourceTree:tree,objects:[...objects.values()],files};parseCapsule(capsule,commit,tree);
 return{capsule,payload};
}
function stageRoot(jobId,commit){need(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(jobId)&&/^[a-f0-9]{40}$/.test(commit));return path.join(BASE,jobId,commit);}
function parentChain(file){
 for(let current=path.dirname(file);;current=path.dirname(current)){
  const s=fs.lstatSync(current);need(s.isDirectory()&&!s.isSymbolicLink()&&fs.realpathSync(current)===current&&s.uid===501&&!(s.mode&0o077));
  if(current===BASE)break;need(current.startsWith(BASE+'/'));
 }
}
function hold(file,maximum){
 parentChain(file);const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const s=fs.fstatSync(fd);need(s.isFile()&&s.nlink===1&&s.uid===501&&!(s.mode&0o077)&&s.size>0&&s.size<=maximum&&fs.realpathSync(file)===file);const bytes=Buffer.alloc(s.size);let at=0;while(at<bytes.length){const n=fs.readSync(fd,bytes,at,bytes.length-at,at);need(n>0);at+=n;}need(stamp(s)===stamp(fs.fstatSync(fd))&&stamp(s)===stamp(fs.lstatSync(file)));return{fd,file,stat:s,bytes};}catch(error){fs.closeSync(fd);throw error;}
}
function verifyPhysicalSource(root,commit,tree){
 need(process.platform==='darwin'&&process.arch==='arm64'&&process.getuid()===501&&root.startsWith(BASE+'/')&&path.basename(root)==='source'&&path.resolve(root)===root);
 const old=holders.get(root);if(old){need(old.commit===commit&&old.tree===tree);old.current();return old;}
 const held=[];try{
  const proof=hold(path.join(root,'.aglit-physical-source.json'),4194304);held.push(proof);const value=JSON.parse(proof.bytes.toString('utf8')),rows=parseCapsule(value,commit,tree);
  for(const name of SOURCE_FILES){const item=hold(path.join(root,name),2097152),row=rows.get(name);held.push(item);need(item.bytes.length===row.size&&sha(item.bytes)===row.sha256&&digest('blob',item.bytes)===row.gitBlob);}
  const result={commit,tree,current(){for(const item of held){parentChain(item.file);need(stamp(item.stat)===stamp(fs.fstatSync(item.fd))&&stamp(item.stat)===stamp(fs.lstatSync(item.file)));const bytes=Buffer.alloc(item.stat.size);let at=0;while(at<bytes.length){const n=fs.readSync(item.fd,bytes,at,bytes.length-at,at);need(n>0);at+=n;}need(sha(bytes)===sha(item.bytes));}},close(){for(const item of held)fs.closeSync(item.fd);holders.delete(root);}};
  result.current();holders.set(root,result);return result;
 }catch(error){for(const item of held)fs.closeSync(item.fd);throw error;}
}
module.exports={SOURCE_FILES,BASE,prepareSource,parseCapsule,verifyPhysicalSource,stageRoot,sha,closed};
