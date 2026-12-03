'use strict';
// Cold shared-package preparation only. These receipts cache compilation; they
// grant no native/source admission and never replace the serving guest runtime.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process');
const root=path.resolve(__dirname,'../..');
const {canonicalSourceRoot}=require('./source-preparation.cjs');
const profile=require('./task-worktree-profile.json').sourceProfiles['shared-native-development'];
const hash=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const generatedTypes=['desktop-api-types.ts','device-adapter-api.ts','docs-examples.ts','public-api-types.ts','host-ios-bridge-client.ts','invitation-runtime-api.ts','deployment-control-api.ts','runtime-api-types.ts','tool-builder-input.ts','tool-schemas.ts','tool-ids.ts','tool-display-metadata.ts'].map(name=>'packages/types/src/generated/'+name);
const generatedOutputs=new Set([...generatedTypes,'packages/public-api-client/src/generated-routes.ts']);
if(fs.existsSync(path.join(root,'packages/types/schema/api/base.yaml')))generatedOutputs.add('packages/types/schema/api.openapi.yaml');
const excluded=new Set(['node_modules','dist','.dev','.cache','.git','.build']);
function sourceStamp(inputs,{authored=false}={}){
 const rows=[],canonicalRoot=canonicalSourceRoot();let visited=0;
 function read(relative){
  if(++visited>20000)throw Error('Shared package input budget exceeded');
  if(authored&&generatedOutputs.has(relative))return;
  const file=path.join(root,relative),s=fs.lstatSync(file);
  if(s.isSymbolicLink()||fs.realpathSync.native(file).toLowerCase()!==path.join(canonicalRoot,relative).toLowerCase())throw Error('Canonical shared package source required: '+relative);
  if(s.isDirectory()){for(const name of fs.readdirSync(file).sort())if(!excluded.has(name)&&!name.startsWith('dist-')&&!name.startsWith('.env'))read(relative+'/'+name)}
  else if(s.isFile()){
   if(generatedOutputs.has(relative)){
    if(s.size>128*1024**2)throw Error('Generated shared input budget exceeded');
    const bytes=fs.readFileSync(file),after=fs.lstatSync(file);
    if(s.dev!==after.dev||s.ino!==after.ino||s.size!==after.size||s.mtimeMs!==after.mtimeMs||s.ctimeMs!==after.ctimeMs)throw Error('Generated shared input changed while reading: '+relative);
    rows.push([relative,crypto.createHash('sha256').update(bytes).digest('hex')]);
   }else rows.push([relative,s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs]);
  }
  else throw Error('Regular shared package source required: '+relative);
 }
 for(const item of inputs)read(item);return hash(rows);
}
function requiredSources(publicApi,web){
 const selected=[...(publicApi?profile.publicApiRequiredSources:[]),...(web?profile.consoleRequiredSources:[])];
 const missing=selected.filter(relative=>!fs.existsSync(path.join(root,relative)));
 if(missing.length)throw Error('Shared development source is incomplete. Create the checkout with --source-profile shared-native-development. Missing: '+missing.join(', '));
}
function run(args){
 const env={...process.env};
 if(env.AGLIT_DEVELOPMENT_SOURCE_OWNER){const reader=path.join(__dirname,'source-preparation-reader.cjs').replace(/\\/g,'/');env.NODE_OPTIONS=(env.NODE_OPTIONS?env.NODE_OPTIONS+' ':'')+'--require '+JSON.stringify(reader)}
 // pnpm's native filtered runner writes a long task-state filename below
 // node_modules. Windows folder-sync paths can exceed its path limit. npm runs
 // the exact existing package script without that extra filtered-task log.
 let command='pnpm',commandArgs=args;
 if(process.platform==='win32'){
  if(args.length!==3||args[0]!=='--filter'||!/^@aglit-ai\/[a-z0-9-]+$/.test(args[1])||!/^[a-z0-9:-]+$/.test(args[2]))throw Error('Exact shared package script required');
  const relative='packages/'+args[1].slice('@aglit-ai/'.length);
  const manifest=JSON.parse(fs.readFileSync(path.join(root,relative,'package.json'),'utf8'));
  if(manifest.name!==args[1]||typeof manifest.scripts?.[args[2]]!=='string')throw Error('Shared package script identity differs');
  command='npm.cmd';commandArgs=['--prefix',relative,'run',args[2]];
 }
 const result=cp.spawnSync(command,commandArgs,{cwd:root,env,stdio:'inherit',shell:process.platform==='win32'});
 if(result.error)throw result.error;
 if(result.status!==0)throw Error('Shared package preparation failed: '+args.join(' '));
}
function outputsExist(outputs){return outputs.every(relative=>{try{const file=path.join(root,relative),s=fs.lstatSync(file);return s.isFile()&&!s.isSymbolicLink()&&s.size>0}catch{return false}})}
function prepareSharedStack({publicApi=true,web=false}={}){
 requiredSources(publicApi,web);
 const targets=[
 {id:'types',inputs:['packages/types/package.json','packages/types/tsconfig.json','packages/types/src','packages/types/schema','scripts/sync','packages/host-app/schema'],outputs:['packages/types/dist/index.js','packages/types/dist/index.d.ts','packages/types/src/generated/tool-schemas.ts','packages/types/src/generated/public-api-types.ts'],generators:[['--filter','@aglit-ai/types','generate:interfaces']],commands:[['--filter','@aglit-ai/types','dev']]},
 {id:'crypto',deps:['types'],inputs:['packages/crypto/src','packages/crypto/scripts','packages/crypto/package.json','packages/crypto/tsconfig.json','packages/crypto/tsconfig.esm.json'],outputs:['packages/crypto/dist/index.js','packages/crypto/dist/request-signing.js','packages/crypto/dist/remote-http-channel.js','packages/crypto/dist/esm/package.json'],commands:[['--filter','@aglit-ai/crypto','build']]},
 {id:'public-api-client',deps:['types','crypto'],inputs:['packages/public-api-client/src','packages/public-api-client/package.json','packages/public-api-client/tsconfig.json'],outputs:['packages/public-api-client/dist/index.js','packages/public-api-client/dist/generated-routes.js','packages/public-api-client/dist/generated-routes.d.ts'],generators:[['--filter','@aglit-ai/public-api-client','generate']],commands:[['--filter','@aglit-ai/public-api-client','dev']]},
 {id:'sdk',deps:['types','crypto','public-api-client'],inputs:['packages/sdk/src','packages/sdk/package.json','packages/sdk/tsconfig.json'],outputs:['packages/sdk/dist/index.js','packages/sdk/dist/index.d.ts'],commands:[['--filter','@aglit-ai/sdk','build:dev']]},
 {id:'host-setup-shared',inputs:['packages/host-setup-shared/package.json','packages/host-setup-shared/tsconfig.native.json','packages/host-setup-shared/src'],outputs:['native/local-account-vault','contracts/account-model-default','contracts/customer-oauth-account','contracts/customer-mac-store-engine'].flatMap(name=>['packages/host-setup-shared/dist/'+name+'.js','packages/host-setup-shared/dist/'+name+'.d.ts']).concat(['packages/host-setup-shared/dist/contracts/customer-mac-vendor-image-catalog.cjs','packages/host-setup-shared/dist/contracts/customer-mac-vendor-image-catalog.json']),commands:[['--filter','@aglit-ai/host-setup-shared','build:native']]},
 {id:'shared-ui',deps:['types','public-api-client'],inputs:['packages/shared-ui/src','packages/shared-ui/package.json','packages/shared-ui/tsconfig.management.json'],outputs:['packages/shared-ui/dist/management/index.js','packages/shared-ui/dist/management/index.d.ts'],commands:[['--filter','@aglit-ai/shared-ui','build:management']]},
 {id:'runtime-ui',deps:['types','shared-ui','public-api-client'],inputs:['packages/runtime-ui/src/management','packages/runtime-ui/package.json','packages/runtime-ui/tsconfig.management.json','packages/runtime-ui/scripts/build-management.cjs','packages/pipeline-app/src/pipeline-config.cjs','packages/pipeline-app/src/pipeline-config.d.cts','packages/pipeline-app/src/pipeline-agent-acceptance.schema.json','packages/pipeline-app/scripts/package-pipeline-definition.cjs'],outputs:['packages/runtime-ui/dist/management/teams/browser.js','packages/runtime-ui/dist/management/pipelines/browser.js','packages/runtime-ui/dist/management/pipeline-config.js','packages/runtime-ui/dist/management/pipeline-config.d.ts'],commands:[['--filter','@aglit-ai/runtime-ui','build:management']]},
 ...(publicApi?[
 {id:'pipeline-ui',deps:['types','shared-ui','public-api-client'],inputs:['packages/runtime-ui/src/management','packages/runtime-ui/tsconfig.management.json','packages/runtime-ui/scripts/build-management.cjs','scripts/build/fix-esm-imports.js','packages/pipeline-app/src','packages/pipeline-app/scripts','packages/pipeline-app/package.json','packages/pipeline-app/tsconfig.app.json'],outputs:['packages/runtime-ui/dist/management/pipelines/index.js','packages/runtime-ui/dist/management/pipeline-config.js','packages/runtime-ui/dist/management/pipeline-config.d.ts','packages/pipeline-app/dist/index.js','packages/pipeline-app/dist/index.d.ts','packages/pipeline-app/dist/remote-browser-source.js','packages/pipeline-app/dist/package-cd-report.cjs'],commands:[['--filter','@aglit-ai/pipeline-app','build:ui']]},
 ]:[])];
 const proofs=new Map(),rules=()=>sourceStamp(['pnpm-lock.yaml','tsconfig.base.json','scripts/dev/shared-stack-prerequisites.cjs']),ruleStamp=rules();
 function inputFor(target,validated=new Set()){
  const dependencies=(target.deps||[]).map(id=>{
   const proof=proofs.get(id);
   if(!proof)throw Error('Shared dependency changed during preparation: '+id);
   // Validate a shared dependency once per synchronous traversal of the DAG.
   // Every top-level check starts fresh, including the post-compilation check.
   if(!validated.has(id)){
    if(inputFor(proof.target,validated)!==proof.input||!outputsExist(proof.target.outputs)||sourceStamp(proof.target.outputs)!==proof.output)throw Error('Shared dependency changed during preparation: '+id);
    validated.add(id);
   }
   return[id,proof.input,proof.output];
  });
  return hash([ruleStamp,sourceStamp(target.inputs),dependencies]);
 }
 for(const target of targets){
  const receipt=path.join(root,'packages',target.id==='pipeline-ui'?'pipeline-app':target.id,'dist','.shared-dev-'+target.id+'.json');
  let cached;try{const s=fs.lstatSync(receipt);if(s.isFile()&&!s.isSymbolicLink()&&s.size<4096)cached=JSON.parse(fs.readFileSync(receipt,'utf8'))}catch{}
  const before=inputFor(target);
  if(rules()!==ruleStamp)throw Error('Shared compiler rules changed during preparation');
  if(cached?.version===2&&cached.input===before&&outputsExist(target.outputs)&&cached.outputs===sourceStamp(target.outputs)){proofs.set(target.id,{target,input:before,output:cached.outputs});continue}
  console.info('[dev] Preparing shared package '+target.id+'.');
  const authoredBefore=sourceStamp(target.inputs,{authored:true});
  for(const command of target.generators||[])run(command);
  if(rules()!==ruleStamp||sourceStamp(target.inputs,{authored:true})!==authoredBefore)throw Error('Authored shared package inputs changed during generation: '+target.id);
  // Generated files are actual tsc inputs. Pin them after the owned generator,
  // then reject every authored/generated/dependency change during compilation.
  const compileInput=inputFor(target);
  for(const command of target.commands)run(command);
  if(rules()!==ruleStamp||sourceStamp(target.inputs,{authored:true})!==authoredBefore||inputFor(target)!==compileInput)throw Error('Shared package inputs changed during compilation: '+target.id);
  if(!outputsExist(target.outputs))throw Error('Shared package build did not produce required outputs: '+target.id);
  const output=sourceStamp(target.outputs),parent=path.dirname(receipt);
  if(fs.realpathSync.native(parent).toLowerCase()!==path.join(canonicalSourceRoot(),path.relative(root,parent)).toLowerCase())throw Error('Canonical shared output directory required');
  const temporary=receipt+'.'+crypto.randomUUID();
  fs.writeFileSync(temporary,JSON.stringify({version:2,input:compileInput,outputs:output})+'\n',{flag:'wx',mode:0o600});
  fs.renameSync(temporary,receipt);proofs.set(target.id,{target,input:compileInput,output});
 }
}
module.exports={prepareSharedStack};
