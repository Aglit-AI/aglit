#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {nativePackageManager}=require('../../../scripts/deploy/native-package-manager.cjs');
const {installSnapshot,sameInstall}=require('./package-cd-install.cjs');
function main(){
  const args=process.argv.slice(2);
  if(args.length!==2||args[0]!=='--package'||!/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/.test(args[1]))throw Error('One package dependency closure required');
  const filter=args[1]+'...',root=execFileSync('git',['rev-parse','--show-toplevel'],{encoding:'utf8',timeout:5000}).trim();
  // These fields identify a pipeline occurrence, not dependency installation.
  // Remove them from both the real installer and the proof collector so no
  // lifecycle hook can observe an input omitted from the cache fingerprint.
  const environment={...process.env,NX_DAEMON:'false',CI:'1'};
  for(const key of ['AGLIT_PIPELINE_RUN_ID','AGLIT_PIPELINE_SOURCE_COMMIT','AGLIT_PIPELINE_CONFIG_REVISION'])delete environment[key];
  const cache=process.env.AGLIT_PIPELINE_CACHE_DIRECTORY;
  if(!cache||!path.isAbsolute(cache)||fs.realpathSync(cache)!==path.resolve(cache)||fs.lstatSync(cache).isSymbolicLink())throw Error('Owned pipeline cache directory required');
  const stat=fs.statSync(cache);
  if(typeof process.getuid==='function'&&(stat.uid!==process.getuid()||stat.mode&0o022))throw Error('Private pipeline cache custody required');
  const file=path.join(cache,'dependency-install-'+crypto.createHash('sha256').update(root+'\0'+filter).digest('hex')+'.json');
  let receipt;
  if(fs.existsSync(file)){
    const before=fs.lstatSync(file);
    if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size>4096||typeof process.getuid==='function'&&(before.uid!==process.getuid()||before.mode&0o077))throw Error('Dependency receipt custody changed');
    receipt=JSON.parse(fs.readFileSync(file,'utf8'));
  }
  const snapshot=installSnapshot(root,filter,{environment});
  if(sameInstall(receipt,snapshot)){console.log('Reusing verified dependency installation');return;}
  const pm=nativePackageManager('pnpm',{env:environment});
  execFileSync(pm.executable,[...pm.args,'install','--frozen-lockfile','--filter',filter],{cwd:root,stdio:'inherit',timeout:1800000,env:environment});
  const current=installSnapshot(root,filter,{environment});
  if(current){
    const temporary=file+'.'+crypto.randomUUID()+'.tmp';
    fs.writeFileSync(temporary,JSON.stringify(current)+'\n',{flag:'wx',mode:0o600});
    fs.renameSync(temporary,file);
  }else console.log('Dependency installation completed; reuse proof is unavailable');
}
if(require.main===module){try{main();}catch(error){console.error(error.message);process.exitCode=1;}}
module.exports={main};
