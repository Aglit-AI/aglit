'use strict';
// Staging controllers adopt this build directly; publication is a separate step.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const updates=require('../../cli/src/updates.cjs');
const installation=require('../../cli/src/installation.cjs');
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
 for(;;){
  if(updates.compareVersions(installation.readInstallation().version,built.version)>=0){console.log('Controller already has this build or newer.');return;}
  const result=await updates.updateFromBuild(receipt);
  console.log(JSON.stringify(result));
  if(!result.deferred)return;
  await new Promise(resolve=>setTimeout(resolve,10000));
 }
}
if(require.main===module)main().catch(error=>{console.error(error.message);process.exitCode=1;});
module.exports={main};
