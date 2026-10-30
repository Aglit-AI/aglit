'use strict';
// Per-request provenance points to one target/ABI source. It is never a closed
// disposable capture, even after the request which selected it has completed.
const path=require('node:path');
const files=require('../../../scripts/deploy/package-receipt-files.cjs');
const schema=require('./package-cd-build-source.schema.json');
const fs=require('node:fs');
const {buildRoot}=require('../../../scripts/deploy/pipeline-storage-paths.cjs');
function attemptRoot(stateDirectory,targetId,requestId){
 const legacy=path.join(stateDirectory,'build-attempts',targetId,requestId);
 return fs.existsSync(legacy)?legacy:path.join(buildRoot(),'build-attempts',targetId,requestId);
}
const cacheRoot=targetId=>path.join(buildRoot(),'build-cache',targetId);
const markerFile=(stateDirectory,targetId,requestId)=>path.join(attemptRoot(stateDirectory,targetId,requestId),'source-layout.json');
function parseSourceLayout(value,stateDirectory,targetId,requestId){
 if(!value||Object.keys(value).sort().join(',')!==schema.required.slice().sort().join(',')||value.kind!==schema.properties.kind.const||value.version!==1||
  !new RegExp(schema.properties.targetId.pattern).test(targetId)||!new RegExp(schema.properties.requestId.pattern).test(requestId)||
  value.targetId!==targetId||value.requestId!==requestId||typeof value.sourceCommit!=='string'||!new RegExp(schema.properties.sourceCommit.pattern).test(value.sourceCommit)||
  typeof value.directory!=='string'||value.directory.length>4096||!path.isAbsolute(value.directory)||path.resolve(value.directory)!==value.directory)throw Error('Original reusable build source binding required');
 const roots=[path.join(stateDirectory,'build-cache',targetId,'builds'),path.join(cacheRoot(targetId),'builds')];
 if(!roots.some(root=>/^(?:darwin|win32|linux)-(?:arm64|x64)-node[1-9][0-9]*[/\\]reusable-v1[/\\]source$/.test(path.relative(root,value.directory))))throw Error('Original target ABI build source required');
 return value;
}
function readSourceLayout(stateDirectory,targetId,requestId){
 const original=files.read(markerFile(stateDirectory,targetId,requestId));
 return original?parseSourceLayout(JSON.parse(original.bytes),stateDirectory,targetId,requestId):undefined;
}
function writeSourceLayout(stateDirectory,targetId,requestId,sourceCommit,directory){
 const value=parseSourceLayout({kind:schema.properties.kind.const,version:1,targetId,requestId,sourceCommit,directory},stateDirectory,targetId,requestId);
 files.exclusive(markerFile(stateDirectory,targetId,requestId),JSON.stringify(value)+'\n');return value;
}
module.exports={attemptRoot,cacheRoot,readSourceLayout,writeSourceLayout,parseSourceLayout};
