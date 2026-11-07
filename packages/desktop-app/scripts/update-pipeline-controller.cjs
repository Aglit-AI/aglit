'use strict';
// Staging controllers adopt this build directly; publication is a separate step.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const updates=require('../../cli/src/updates.cjs');
const installation=require('../../cli/src/installation.cjs');
const {spawnSync}=require('node:child_process');
async function main(){
 const settings=updates.settings();
 if(process.platform!=='darwin'||!settings.automatic||settings.channel!=='canary'||!fs.existsSync(path.join(installation.root,'installation.json'))){
  console.log('Local staging controller updates are not enabled on this builder.');return;
 }
 const root=path.resolve(__dirname,'../../..');
 const built=JSON.parse(fs.readFileSync(path.join(root,'.deploy-state/desktop-app-package.json'),'utf8'));
 const match=/^github-build-([a-f0-9-]{36})$/.exec(path.basename(path.dirname(built.directory)));
 if(!match)throw Error('Original local build operation required');
 const receipt=path.join(os.homedir(),'.aglit-ai/pipelines/release-artifacts/.package-operations-desktop-app',match[1],'built-package-receipt.json');
 if(updates.compareVersions(installation.readInstallation().version,built.version)>=0){console.log('Controller already has this build or newer.');return;}
 // Pipeline and operator updates share the public CLI activation path.
 const child=spawnSync(process.execPath,[path.join(root,'packages/cli/bin/aglit.cjs'),'update','--build',receipt,'--json'],{encoding:'utf8',windowsHide:true,env:process.env,maxBuffer:1024*1024});
 if(child.error||child.status!==0)throw Error('Staging CLI update failed; original build and profile retained.');
 const result=JSON.parse(child.stdout.trim());
 console.log(JSON.stringify(result));
 if(result.updated===true&&updates.compareVersions(installation.readInstallation().version,built.version)>=0)return;
 if(!result.deferred&&!result.updating)throw Error('Staging CLI did not confirm the built version.');
 if(process.env.AGLIT_PIPELINE_RESULT_FILE){
  fs.writeFileSync(process.env.AGLIT_PIPELINE_RESULT_FILE,JSON.stringify({version:1,pending:true,message:'Staging CLI update deferred: '+(result.reason||'another-update')}),{mode:0o600});
 }
}
if(require.main===module)main().catch(error=>{console.error(error.message);process.exitCode=1;});
module.exports={main};
