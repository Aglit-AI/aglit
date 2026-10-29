'use strict';
// Cold shared-package preparation only. These receipts cache compilation; they
// grant no native/source admission and never replace the serving guest runtime.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process');
const root=path.resolve(__dirname,'../..');
const profile=require('./task-worktree-profile.json').sourceProfiles['shared-native-development'];
const hash=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const excluded=new Set(['node_modules','dist','.dev','.cache','.git','.build']);
function sourceStamp(inputs){
 const rows=[];let visited=0;
 function read(relative){
  if(++visited>20000)throw Error('Shared package input budget exceeded');
  const file=path.join(root,relative),s=fs.lstatSync(file);
  if(s.isSymbolicLink()||fs.realpathSync.native(file).toLowerCase()!==file.toLowerCase())throw Error('Canonical shared package source required: '+relative);
  if(s.isDirectory()){for(const name of fs.readdirSync(file).sort())if(!excluded.has(name)&&!name.startsWith('dist-')&&!name.startsWith('.env'))read(relative+'/'+name)}
  else if(s.isFile())rows.push(relative.startsWith('packages/types/src/generated/')?[relative,hash(fs.readFileSync(file))]:[relative,s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs]);
  else throw Error('Regular shared package source required: '+relative);
 }
 for(const item of inputs)read(item);return hash(rows);
}
function requiredSources(publicApi,web){
 const selected=[...(publicApi?profile.publicApiRequiredSources:[]),...(web?profile.consoleRequiredSources:[])];
 const missing=selected.filter(relative=>!fs.existsSync(path.join(root,relative)));
 if(missing.length)throw Error('Shared development source is incomplete. Create the checkout with --source-profile shared-native-development. Missing: '+missing.join(', '));
}
function run(args){const result=cp.spawnSync(process.platform==='win32'?'pnpm.cmd':'pnpm',args,{cwd:root,env:process.env,stdio:'inherit',shell:process.platform==='win32'});if(result.error||result.status!==0)throw Error('Shared package preparation failed: '+args.join(' '))}
function outputsExist(outputs){return outputs.every(relative=>{try{const file=path.join(root,relative),s=fs.lstatSync(file);return s.isFile()&&!s.isSymbolicLink()&&s.size>0}catch{return false}})}
function prepareSharedStack({publicApi=true,web=false}={}){
 requiredSources(publicApi,web);
 const targets=[
 {id:'types',inputs:['packages/types/src','packages/types/schema','scripts/sync','packages/host-app/schema'],outputs:['packages/types/dist/index.js','packages/types/dist/index.d.ts','packages/types/src/generated/tool-schemas.ts','packages/types/src/generated/public-api-types.ts'],commands:[['--filter','@aglit-ai/types','generate:interfaces'],['--filter','@aglit-ai/types','dev']]},
 {id:'crypto',deps:['types'],inputs:['packages/crypto/src','packages/crypto/scripts','packages/crypto/package.json','packages/crypto/tsconfig.json','packages/crypto/tsconfig.esm.json'],outputs:['packages/crypto/dist/index.js','packages/crypto/dist/request-signing.js','packages/crypto/dist/remote-http-channel.js','packages/crypto/dist/esm/package.json'],commands:[['--filter','@aglit-ai/crypto','build']]},
 {id:'public-api-client',deps:['types','crypto'],inputs:['packages/public-api-client/src','packages/public-api-client/package.json','packages/public-api-client/tsconfig.json'],outputs:['packages/public-api-client/dist/index.js','packages/public-api-client/dist/generated-routes.js','packages/public-api-client/dist/generated-routes.d.ts'],commands:[['--filter','@aglit-ai/public-api-client','build']]},
 ...(publicApi?[
 {id:'shared-ui',deps:['types','public-api-client'],inputs:['packages/shared-ui/src','packages/shared-ui/package.json','packages/shared-ui/tsconfig.management.json'],outputs:['packages/shared-ui/dist/management/index.js','packages/shared-ui/dist/management/index.d.ts'],commands:[['--filter','@aglit-ai/shared-ui','build:management']]},
 {id:'pipeline-ui',deps:['types','shared-ui','public-api-client'],inputs:['packages/pipeline-app/src','packages/pipeline-app/scripts','packages/pipeline-app/package.json','packages/pipeline-app/tsconfig.app.json'],outputs:['packages/pipeline-app/dist/index.js','packages/pipeline-app/dist/index.d.ts','packages/pipeline-app/dist/remote-browser-source.js','packages/pipeline-app/dist/package-cd-report.cjs'],commands:[['--filter','@aglit-ai/pipeline-app','build:ui']]},
 {id:'team-app',deps:['types','shared-ui','public-api-client'],inputs:['packages/team-app/src','packages/team-app/package.json','packages/team-app/tsconfig.app.json'],outputs:['packages/team-app/dist/index.js'],commands:[['--filter','@aglit-ai/team-app','build:module']]}
 ]:[])];
 const stamps=new Map(),lock=sourceStamp(['pnpm-lock.yaml','scripts/dev/shared-stack-prerequisites.cjs']);
 for(const target of targets){
  const input=()=>hash([1,lock,sourceStamp(target.inputs),(target.deps||[]).map(id=>[id,stamps.get(id)])]);
  const receipt=path.join(root,'packages',target.id==='pipeline-ui'?'pipeline-app':target.id,'dist','.shared-dev-'+target.id+'.json');
  let cached;try{const s=fs.lstatSync(receipt);if(s.isFile()&&!s.isSymbolicLink()&&s.size<4096)cached=JSON.parse(fs.readFileSync(receipt,'utf8'))}catch{}
  const before=input();
  if(cached?.version===1&&cached.input===before&&outputsExist(target.outputs)&&cached.outputs===sourceStamp(target.outputs)){stamps.set(target.id,before);continue}
  console.info('[dev] Preparing shared package '+target.id+'.');
  for(const command of target.commands)run(command);
  if(!outputsExist(target.outputs))throw Error('Shared package build did not produce required outputs: '+target.id);
  const after=input(),parent=path.dirname(receipt);
  if(fs.realpathSync.native(parent).toLowerCase()!==parent.toLowerCase())throw Error('Canonical shared output directory required');
  const temporary=receipt+'.'+crypto.randomUUID();
  fs.writeFileSync(temporary,JSON.stringify({version:1,input:after,outputs:sourceStamp(target.outputs)})+'\n',{flag:'wx',mode:0o600});
  fs.renameSync(temporary,receipt);stamps.set(target.id,after);
 }
}
module.exports={prepareSharedStack};
