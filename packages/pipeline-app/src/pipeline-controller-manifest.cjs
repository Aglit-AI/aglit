'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const TRUSTED_REPOSITORY='git@github.com:Aglit-AI/monorepo.git',MAX_FILES=2048,MAX_TOTAL=128*1024*1024;
function privateDirectory(root,{nativeCustody,building=false}={}){
 if(process.platform==='win32'&&!building){if(!nativeCustody?.assertCurrent)throw Error('Native Windows controller file custody is required');nativeCustody.assertCurrent();}
 const absolute=path.resolve(root);let current=path.parse(absolute).root;
 for(const component of absolute.slice(current.length).split(path.sep)){if(!component)continue;current=path.join(current,component);const stat=fs.lstatSync(current);if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('Real controller source directories required');}
 const stat=fs.lstatSync(absolute);if(process.platform!=='win32'&&(stat.uid!==process.getuid()&&stat.uid!==0||(stat.mode&0o022)))throw Error('Controller source owner custody required');
 return absolute;
}
function digest(bytes){return crypto.createHash('sha256').update(bytes).digest('hex');}
function file(root,name){
 if(typeof name!=='string'||name.length>1024||name.includes('\\')||name.split('/').some(value=>!value||value==='.'||value==='..')||path.isAbsolute(name))throw Error('Relative immutable controller file required');
 let current=root;for(const part of name.split('/')){current=path.join(current,part);const stat=fs.lstatSync(current);if(stat.isSymbolicLink())throw Error('Controller source symlink refused');}
 const stat=fs.lstatSync(current);if(!stat.isFile()||stat.size>MAX_TOTAL)throw Error('Bounded controller file required');
 if(process.platform!=='win32'&&(stat.uid!==process.getuid()&&stat.uid!==0||(stat.mode&0o022)))throw Error('Controller file owner custody required');
 const fd=fs.openSync(current,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
 try{const held=fs.fstatSync(fd);if(held.dev!==stat.dev||held.ino!==stat.ino||held.size!==stat.size)throw Error('Controller file changed');const data=fs.readFileSync(fd);return {path:name,sha256:digest(data),size:data.length};}finally{fs.closeSync(fd);}
}
function validateManifest(input){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).sort().join(',')!=='abi,branch,createdAt,entry,files,repositoryUrl,sourceCommit,version'||input.version!==1||input.abi!==2||input.repositoryUrl!==TRUSTED_REPOSITORY||input.branch!=='master'||!/^[a-f0-9]{40}$/.test(input.sourceCommit)||typeof input.createdAt!=='string'||!Number.isFinite(Date.parse(input.createdAt))||!Array.isArray(input.files)||!input.files.length||input.files.length>MAX_FILES)throw Error('Trusted immutable controller manifest required');
 let total=0;const names=new Set();
 for(const item of input.files){if(!item||Object.keys(item).sort().join(',')!=='path,sha256,size'||typeof item.path!=='string'||names.has(item.path)||!/^[a-f0-9]{64}$/.test(item.sha256)||!Number.isSafeInteger(item.size)||item.size<0)throw Error('Invalid controller source receipt');names.add(item.path);total+=item.size;}
 if(total>MAX_TOTAL||!names.has(input.entry))throw Error('Controller source closure exceeds bound');
 return input;
}
function createManifest({root,sourceCommit,entry,files}){
 root=privateDirectory(root,{building:true});if(!Array.isArray(files)||new Set(files).size!==files.length)throw Error('Exact controller closure required');
 return validateManifest({version:1,abi:2,repositoryUrl:TRUSTED_REPOSITORY,branch:'master',sourceCommit,entry,files:[...files].sort().map(name=>file(root,name)),createdAt:new Date().toISOString()});
}
function controllerCodeFingerprint(input){
 const {abi,entry,files}=validateManifest(input);
 const closure=files.map(({path,sha256,size})=>[path,sha256,size]);
 closure.sort(([left],[right])=>left<right?-1:left>right?1:0);
 return digest(JSON.stringify([abi,entry,closure]));
}
function verifyManifest(root,input,options={}){
 root=privateDirectory(root,options);const manifest=validateManifest(input);
 for(const expected of manifest.files){const actual=file(root,expected.path);if(actual.sha256!==expected.sha256||actual.size!==expected.size)throw Error('Installed controller generation changed');}
 options.nativeCustody?.assertCurrent();
 return {root,entry:path.join(root,manifest.entry),manifest,manifestSha256:digest(Buffer.from(JSON.stringify(manifest))),codeFingerprint:controllerCodeFingerprint(manifest)};
}
module.exports={TRUSTED_REPOSITORY,createManifest,verifyManifest,validateManifest,controllerCodeFingerprint};
