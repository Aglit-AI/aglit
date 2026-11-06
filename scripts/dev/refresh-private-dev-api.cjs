#!/usr/bin/env node
'use strict';
// Compile only: --dry-run cannot publish a Worker. Serving keeps its previous
// snapshot until compilation succeeds. Auth keys and local storage stay put.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawn,execFileSync}=require('node:child_process');
async function refresh(){
 const root=path.resolve(__dirname,'../..'),state=path.join(os.homedir(),'.aglit-ai/development/private-dev-api');
 const liveConfig=path.join(state,'wrangler.json'),previousConfig=fs.readFileSync(liveConfig);
 const current=JSON.parse(previousConfig);
 if(current.name!=='aglit-private-development-api'||!['https://console.aglit.app','https://dev.aglit.ai'].includes(current.vars?.AGLIT_APP_ORIGIN))throw Error('Private Dev Worker required');
 // Source changes may add a Durable Object. Refresh its local binding and
 // migration together with the compiled snapshot, preserving private settings.
 const canonical=require('smol-toml').parse(fs.readFileSync(path.join(root,'packages/public-api/wrangler.toml'),'utf8'));
 const retiredClasses=new Set((canonical.migrations||[]).flatMap(migration=>migration.deleted_classes||[]));
 const bindings=(current.durable_objects?.bindings||[]).filter(binding=>binding.script_name||!retiredClasses.has(binding.class_name)),migrations=[...(current.migrations||[])];
 for(const binding of canonical.durable_objects?.bindings||[]){
  const existing=bindings.find(item=>item.name===binding.name);
  if(existing&&existing.class_name!==binding.class_name)throw Error('Local Durable Object binding conflicts with source');
  if(!existing)bindings.push(binding);
 }
 for(const migration of canonical.migrations||[])if(!migrations.some(item=>item.tag===migration.tag))migrations.push(migration);
 const updatedConfig={...current,durable_objects:{...current.durable_objects,bindings},migrations};
 const writeConfig=body=>{fs.writeFileSync(liveConfig+'.next',body,{mode:0o600});fs.renameSync(liveConfig+'.next',liveConfig);};
 const output=path.join(os.homedir(),'.aglit-ai/pipelines/private-dev-api-snapshot');
 const build=path.join(output,'build-'+Date.now());fs.mkdirSync(build,{recursive:true,mode:0o700});
 const config={...updatedConfig,main:path.join(root,'packages/public-api/src/worker/public-api-worker.ts'),no_bundle:false,find_additional_modules:false,alias:{...current.alias,'@aglit-ai/types/task-email-template':path.join(root,'packages/types/src/task-email-template.ts')}};
 const configFile=path.join(build,'wrangler.json');fs.writeFileSync(configFile,JSON.stringify(config),{mode:0o600});
 const cli=path.join(path.dirname(require.resolve('wrangler/package.json')),'bin/wrangler.js');
 await new Promise((resolve,reject)=>{
  const child=spawn(process.execPath,[cli,'deploy','--dry-run','--config',configFile,'--outdir',path.join(build,'compiled')],{cwd:state,env:{...process.env,WRANGLER_SEND_METRICS:'false',WRANGLER_LOG:'error'},stdio:'inherit'});
  child.on('error',reject);child.on('exit',code=>code===0?resolve():reject(Error('Private API compilation failed; previous snapshot retained')));
 });
 const source=path.join(build,'compiled/public-api-worker.js');if(!fs.existsSync(source))throw Error('Compiled Worker missing; previous snapshot retained');
 const target=path.join(output,'public-api-worker.mjs'),previous=fs.readFileSync(target),next=fs.readFileSync(source);
 fs.writeFileSync(path.join(build,'previous-worker.mjs'),previous,{mode:0o600});
 const publish=body=>{const temporary=target+'.next';fs.writeFileSync(temporary,body,{mode:0o600});fs.renameSync(temporary,target);};
 fs.writeFileSync(path.join(build,'previous-config.json'),previousConfig,{mode:0o600});
 const configurationChanged=JSON.stringify(updatedConfig)!==JSON.stringify(current);
 if(configurationChanged)writeConfig(JSON.stringify(updatedConfig,null,2));
 publish(next);
 if(configurationChanged){
  try{execFileSync('/bin/launchctl',['kickstart','-k',`gui/${process.getuid()}/ai.aglit.development.private-api`],{stdio:'pipe',timeout:15000});}
  catch{publish(previous);writeConfig(previousConfig);throw Error('Private Dev API reload failed; restored previous snapshot and configuration');}
 }
 const deadline=Date.now()+30000;
 while(Date.now()<deadline){
  try{
   const response=await fetch('http://127.0.0.1:58887/health',{headers:{Host:new URL(current.vars.AGLIT_APP_ORIGIN).hostname},signal:AbortSignal.timeout(3000)});
   const health=await response.json();
   if(response.status===200&&health.status==='healthy'&&health.environment==='development'){console.log('Private Dev API rebuilt and responding; no Worker was deployed.');return;}
  }catch{}
  await new Promise(resolve=>setTimeout(resolve,500));
 }
 publish(previous);writeConfig(previousConfig);throw Error('New Dev API did not become ready; restored previous compiled snapshot and configuration');
}
module.exports={refresh};if(require.main===module)refresh().catch(error=>{console.error(error.message);process.exitCode=1;});
