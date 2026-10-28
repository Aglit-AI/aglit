#!/usr/bin/env node
'use strict';
// Development orchestration only. Never starts Host source, installs a package,
// recreates a VM, publishes a release or runs a second API against its profile.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawn,execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'../../..');
const requestScript=path.join(__dirname,'request-windows-original-source.cjs');
const report=value=>process.stdout.write(JSON.stringify(value)+'\n');
async function request(args){
 const started=Date.now();report({phase:'original-host-request',action:args[0]});
 const code=await new Promise((resolve,reject)=>{
  const child=spawn(process.execPath,[requestScript,...args],{cwd:root,stdio:'inherit',windowsHide:true});
  child.once('error',reject);child.once('close',resolve);
 });
 report({phase:'original-host-request-finished',action:args[0],elapsedMs:Date.now()-started,exitCode:code});
 if(code!==0)process.exitCode=code||1;
}
async function main(){
 if(process.platform!=='win32')throw Error('Run this command on the original Windows development host');
 const [action,...args]=process.argv.slice(2);
 if(action==='renderer-start'&&args.length===0){
  const source=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
  return request(['start',root,source]);
 }
 if(action==='renderer-stop'&&args.length===1)return request(['stop',args[0]]);
 if(action==='apply'&&args.length===3)return request(['reload-runtime',...args]);
 if(action!=='backend')throw Error('Usage: renderer-start | renderer-stop <lease-id> | apply <archive> <sha256> <source> | backend --baseline-root <directory> --output <new.runtime.gz> --work-directory <new-directory> --configuration <original-pipeline-config>');
 const options={},names={'--baseline-root':'baselineRoot','--output':'output','--work-directory':'workDirectory','--configuration':'configurationPath'};
 for(let i=0;i<args.length;i+=2){const name=names[args[i]];if(!name||!args[i+1]||options[name])throw Error('Use the documented backend options');options[name]=args[i+1];}
 if(Object.keys(options).length!==4)throw Error('All four backend paths are required');
 const publisher=require('../../../scripts/deploy/pipeline-windows-runtime-publisher.cjs');
 const configurationDigest=crypto.createHash('sha256').update(fs.readFileSync(options.configurationPath)).digest('hex');
 const guard=await publisher.inspectWindowsRuntimePublisher({configurationPath:options.configurationPath,configurationDigest});
 publisher.verifyWindowsRuntimePublisherProof(guard.proof);
 await guard.assertUnchanged();
 const configuration=JSON.parse(fs.readFileSync(options.configurationPath,'utf8'));
 await guard.assertUnchanged();
 const started=Date.now();report({phase:'compile-signed-javascript',publisherKeyId:guard.proof.keyId,output:options.output,workDirectory:options.workDirectory});
 const artifact=await require('../../desktop-app/scripts/build-runtime-release.cjs').buildRuntimeRelease({baselineRoot:options.baselineRoot,output:options.output,workDirectory:options.workDirectory,signingKeyPath:configuration.runtimeRelease.signingKeyPath});
 await guard.assertUnchanged();
 report({phase:'signed-javascript-ready',source:artifact.source,sha256:artifact.sha256,bytes:artifact.bytes,baselineFingerprint:artifact.baselineFingerprint,output:options.output,elapsedMs:Date.now()-started});
 // No package/Store publication. The original signed Host forwards only this
 // archive; guest signature/baseline admission and generation drain stay intact.
 await request(['reload-runtime',options.output,artifact.sha256,artifact.source]);
}
main().catch(error=>{process.stderr.write((error instanceof Error?error.message:'Windows development command failed')+'\n');process.exitCode=1});
