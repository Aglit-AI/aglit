#!/usr/bin/env node
'use strict';
const path=require('node:path'),{spawnSync,execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..');
function run(executable,args,cwd=root,env=process.env){
 const result=spawnSync(executable,args,{cwd,env,stdio:'inherit',windowsHide:true});
 if(result.error||result.signal||result.status!==0)throw Object.assign(Error('Staging environment command failed'),{exitCode:result.status||1});
}
function packageCommand(name,command,env=process.env){
 const manager=require('../deploy/native-package-manager.cjs').nativePackageManager('pnpm');
 run(manager.executable,[...manager.args,'--dir',path.join(root,'packages',name),'run',command],root,env);
}
async function main(){
 const action=process.argv[2];if(process.argv.length!==3||!['build','deploy','verify'].includes(action))throw Error('Use staging environment build, deploy or verify');
 if(action==='build'){
  packageCommand('public-api','build:raw');
  packageCommand('web-app','build',{...process.env,AGLIT_WEB_OUTPUT_SLOT:'environment-mirror'});
 }else if(action==='deploy'){
  packageCommand('public-api','deploy:staging');
  run(process.execPath,[path.join(root,'scripts/dev/private-production-web-mirror.cjs'),'--publish-environment']);
 }else{
  run(process.execPath,[path.join(__dirname,'verify.cjs')]);
  const source=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
  for(const [origin,entry] of [['https://staging.aglit.ai','website'],['https://console.staging.aglit.ai','app']]){
   const response=await fetch(origin+'/release.json',{redirect:'error',headers:{'Cache-Control':'no-cache'},signal:AbortSignal.timeout(15000)});
   const release=await response.json();
   if(!response.ok||release.version!==1||release.entry!==entry||release.revision!==source||response.headers.get('x-aglit-mirror-revision')!==source)throw Error('Staging '+entry+' differs from the admitted API source');
  }
  console.log('Verified staging website, Console and API at '+source);
 }
}
main().catch(error=>{console.error(error.message);process.exitCode=error.exitCode||1;});
