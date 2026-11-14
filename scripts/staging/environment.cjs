#!/usr/bin/env node
'use strict';
const path=require('node:path'),{spawnSync}=require('node:child_process');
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
 const action=process.argv[2];
 if(action==='recover-transfer'){if(process.argv.length!==5)throw Error('Use recover-transfer OWNER BINDING_SHA256');return run(process.execPath,[path.join(__dirname,'deploy.cjs'),'--recover-transfer',...process.argv.slice(3)]);}
 if(process.argv.length!==3||!['build','deploy','verify'].includes(action))throw Error('Use staging environment build, deploy, verify or recover-transfer');
 if(action==='build'){
  packageCommand('public-api','build:raw');
 }else if(action==='deploy'){
  packageCommand('public-api','deploy:staging');
 }else{
  run(process.execPath,[path.join(__dirname,'verify.cjs'),'--verify-console-alias']);
 }
}
main().catch(error=>{console.error(error.message);process.exitCode=error.exitCode||1;});
