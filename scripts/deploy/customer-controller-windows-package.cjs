'use strict';
// Build-only admission; never shipped in the controller or guest baseline.
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const shared=require('./customer-controller-package.cjs');
const custody=require('./customer-controller-windows-custody.cjs');
const schema=require('./customer-controller-package.schema.json');
const {assertPublicHostBytes}=require('./host-release-privacy.cjs');
const same=(a,b)=>a.toLowerCase()===b.toLowerCase();
function read(file,maximum=33554432){if(process.platform!=='win32'||!path.isAbsolute(file)||!same(path.resolve(file),file))throw Error('Canonical Windows package input required');
 const bytes=custody.heldBytes(file,maximum);if(bytes.length>maximum)throw Error('Bounded Windows package input required');return bytes;}
function admit(manifestPath,source,repo){const original=read(manifestPath,1048576),manifest=shared.parse(JSON.parse(original));
 if(manifest.sourceCommit!==source)throw Error('Windows controller build source differs');
 if(!manifest.windowsProfileAcl)throw Error('Native Windows profile ACL binding required');
 const parent=path.dirname(manifestPath),app=path.join(parent,'app');custody.admitWindowsDirectoryBatch([parent,app,path.join(app,'controller'),path.join(app,'renderer')],true);
 const profileAclFile=path.join(parent,'native',manifest.windowsProfileAcl.path),profileAclBytes=read(profileAclFile,4194304);
 if(profileAclBytes.length!==manifest.windowsProfileAcl.bytes||shared.hash(profileAclBytes)!==manifest.windowsProfileAcl.sha256)throw Error('Actual native profile ACL bytes differ');
 const env={...process.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'NUL',GIT_CONFIG_SYSTEM:'NUL',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'};
 const git=args=>execFileSync('git',['-C',repo,...args],{env,encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:15000,maxBuffer:1048576}).trim();
 const assertSource=()=>{if(git(['rev-parse','HEAD'])!==source||git(['status','--porcelain','--untracked-files=no']))throw Error('Clean frozen Windows controller source required');};assertSource();
 const sourceFiles=manifest.sourceInputs.map(row=>path.join(repo,row.path)),sourceBytes=custody.heldPublicWindowsBatch(sourceFiles);
 for(const [index,row]of manifest.sourceInputs.entries()){if(shared.hash(sourceBytes[index])!==row.sha256)throw Error('Actual Windows compiler inputs changed');
  if(!row.path.includes('node_modules/')){const frozen=execFileSync('git',['-C',repo,'show',source+':'+row.path],{env,stdio:['ignore','pipe','ignore'],timeout:15000,maxBuffer:33554432});if(shared.hash(frozen)!==row.sha256)throw Error('Windows compiler input differs from frozen source');}}
 const verify=()=>{assertSource();
  if(!read(profileAclFile,4194304).equals(profileAclBytes))throw Error('Native profile ACL binding changed');
  custody.admitWindowsDirectoryBatch([parent,app,path.join(app,'controller'),path.join(app,'renderer')],true);
  const actual=[];const visit=(dir,prefix='')=>{for(const item of fs.readdirSync(dir,{withFileTypes:true})){const full=path.join(dir,item.name),name=prefix+item.name;if(item.isSymbolicLink())throw Error('Windows controller link denied');if(item.isDirectory())visit(full,name+'/');else if(item.isFile())actual.push(name);else throw Error('Windows controller special file denied');}};visit(app);
  if(actual.sort().join(',')!==[...schema.properties.files.items.properties.path.enum].sort().join(','))throw Error('Unadmitted Windows controller runtime files');
  const files=custody.heldPublicWindowsBatch([manifestPath,...manifest.files.map(row=>path.join(app,row.path))]);if(!files[0].equals(original))throw Error('Windows controller compile receipt changed');
  for(const [index,row]of manifest.files.entries()){const bytes=files[index+1];if(bytes.length!==row.bytes||shared.hash(bytes)!==row.sha256)throw Error('Actual Windows controller output differs');assertPublicHostBytes(bytes);}
 const pkg=JSON.parse(files[manifest.files.findIndex(row=>row.path==='package.json')+1]);
 if(!pkg||Object.keys(pkg).sort().join(',')!=='dependencies,main,name,private,version'||pkg.name!=='aglit-host-app'||pkg.main!=='controller/main.cjs'||pkg.version!==manifest.version||pkg.private!==true||!pkg.dependencies||Object.keys(pkg.dependencies).length)throw Error('Dependency-free Windows controller entry required');
 };verify();return Object.freeze({manifest,app,verify,assertSource,profileAclFile,profileAclBytes});
}
function verifyAsar(archive,admitted,asar){
 const entries=asar.listPackage(archive).map(name=>name.replace(/^[/\\]+/,'').replace(/\\/g,'/')).filter(name=>!['controller','renderer'].includes(name)).sort();
 if(entries.join(',')!==[...schema.properties.files.items.properties.path.enum].sort().join(','))throw Error('Windows controller ASAR contains unadmitted runtime files');
 for(const row of admitted.manifest.files){const native=row.path.split('/').join(path.sep),stat=asar.statFile(archive,native);
  if(stat.link||stat.unpacked)throw Error('Windows controller code must remain in its ASAR');const bytes=asar.extractFile(archive,native);
  if(bytes.length!==row.bytes||shared.hash(bytes)!==row.sha256)throw Error('Windows controller ASAR bytes differ');assertPublicHostBytes(bytes);}
}
module.exports={admit,read,hash:shared.hash,verifyAsar};
