'use strict';
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
function create(directory,deviceId,fingerprint,{publicKey,includePhysical=true}={}){
 fs.mkdirSync(directory,{recursive:true,mode:0o700});
 const registry=[{deviceId:'0000000000000001',platform:'win',runtimeTarget:'vm',tags:['iris'],dns:'iris.tailnet.ts.net'}];
 if(includePhysical)registry.push({deviceId,platform:'win',runtimeTarget:'host',dns:'iris.tailnet.ts.net',deviceIdentity:{publicKeyFingerprint:fingerprint,...(publicKey?{publicKey}:{})}});
 const file=path.join(directory,'packages/pipeline-app/data/managed-device-registry.json');fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});fs.writeFileSync(file,JSON.stringify(registry));
 const git=args=>execFileSync('git',['-c','core.hooksPath=/dev/null','-c','commit.gpgsign=false','-c','user.name=Acceptance Fixture','-c','user.email=fixture@example.invalid','-C',directory,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 git(['init','-q']);git(['add','packages/pipeline-app/data/managed-device-registry.json']);git(['commit','-qm','Fixture original physical target']);
 return {sourceRoot:directory,sourceCommit:git(['rev-parse','HEAD']),registry,file};
}
module.exports={create};
