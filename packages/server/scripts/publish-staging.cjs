#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {parseArgs}=require('node:util'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'../../..'),registry='https://registry.npmjs.org/';
const {auditTar,allowedFiles}=require('./audit-package.cjs');
const {auditPublicationTar}=require('./audit-publication.cjs');
const privacy=require('../../../scripts/deploy/release-privacy-policy.cjs');
function need(value,code){if(!value)throw Error(code);}
function digest(file,algorithm='sha256'){return crypto.createHash(algorithm).update(fs.readFileSync(file)).digest(algorithm==='sha512'?'base64':'hex');}
async function metadata(){const response=await fetch(registry+'@aglit-ai%2fserver?staging-readback='+crypto.randomUUID(),{headers:{'Cache-Control':'no-cache'},redirect:'error',signal:AbortSignal.timeout(15000)});if(response.status===404)return null;need(response.ok,'SERVER_REGISTRY_READ_FAILED');return response.json();}
function companyMetadata(value,version,integrity,protectedTags){
 const item=value?.versions?.[version];need(item?.dist?.integrity===integrity&&value['dist-tags']?.staging===version,'SERVER_REGISTRY_BINDING');
 need(value['dist-tags']?.latest===protectedTags.latest&&value['dist-tags']?.canary===protectedTags.canary,'SERVER_PROTECTED_TAG_CHANGED');
 for(const person of [item._npmUser,...(item.maintainers||[]),...(value.maintainers||[])])need(person?.name==='aglit-ai-dev'&&person.email==='developers@aglit.ai'&&Object.keys(person).sort().join(',')==='email,name','SERVER_COMPANY_PUBLISHER_REQUIRED');
 need(!('_from'in item)&&!('_resolved'in item),'SERVER_PRIVATE_METADATA_PATH');
 privacy.assertPrivateIdentityAbsent(JSON.stringify({item,maintainers:value.maintainers,readme:value.readme}));
 return item;
}
async function main(){
 const {values}=parseArgs({options:{'source-root':{type:'string'},artifact:{type:'string'},source:{type:'string'},publish:{type:'boolean'},reconcile:{type:'boolean'}}});
 need(process.platform==='darwin'&&process.getuid()===501,'SERVER_ORIGINAL_PUBLISHER_REQUIRED');
 const uuid=spawnSync('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],{encoding:'utf8'});
 need(uuid.status===0&&uuid.stdout.includes('5945F500-1E21-577A-B356-AC3C6654A236'),'SERVER_ORIGINAL_PUBLISHER_REQUIRED');
 need(/^[a-f0-9]{40}$/.test(values.source||''),'SERVER_EXACT_SOURCE_REQUIRED');
 const sourceRoot=fs.realpathSync(values['source-root']),artifact=fs.realpathSync(values.artifact);
 need(sourceRoot.startsWith(path.join(os.homedir(),'.aglit-ai/pipelines')+path.sep),'SERVER_GENERATED_SOURCE_REQUIRED');
 if(values.reconcile){
  need(!values.publish,'SERVER_RECONCILIATION_CANNOT_PUBLISH');
  const manifest=require(path.join(sourceRoot,'scripts/staging/runtime.cjs')).manifestAt(artifact);need(manifest.sourceSha===values.source,'SERVER_RECONCILIATION_SOURCE');
  const parent=path.join(os.homedir(),'.aglit-ai/pipelines/server-staging-npm'),version='0.1.0-staging.g'+values.source.slice(0,12),directory=path.join(parent,version),file=path.join(directory,'publication.json');
  const receipt=JSON.parse(fs.readFileSync(file,'utf8')),intent=JSON.parse(fs.readFileSync(path.join(directory,'publication-intent.json'),'utf8'));
  need(receipt.sourceCommit===values.source&&receipt.packageVersion===version&&receipt.name==='@aglit-ai/server'&&receipt.tag==='staging'&&receipt.accepted===true&&intent.sourceCommit===values.source&&intent.attempted===true&&receipt.integrity===intent.integrity,'SERVER_ORIGINAL_PUBLICATION_REQUIRED');
  const packed=path.join(directory,'aglit-ai-server-'+version+'.tgz');need(digest(packed)===receipt.sha256&&'sha512-'+digest(packed,'sha512')===receipt.integrity,'SERVER_ORIGINAL_ARCHIVE_CHANGED');
  const lease=path.join(parent,'publication.lock');fs.mkdirSync(lease,{mode:0o700});
  try{
   const item=companyMetadata(await metadata(),version,receipt.integrity,receipt.protectedTags),url=new URL(item.dist.tarball);need(url.origin==='https://registry.npmjs.org'&&!url.username&&!url.password,'SERVER_PUBLIC_ARCHIVE_ORIGIN');
   const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(30000)});need(response.ok,'SERVER_PUBLIC_DOWNLOAD_FAILED');const bytes=Buffer.from(await response.arrayBuffer());need(bytes.length===fs.statSync(packed).size,'SERVER_PUBLIC_DOWNLOAD_SIZE');
   const downloaded=path.join(directory,'registry-download.tgz');fs.writeFileSync(downloaded,bytes,{mode:0o600});need(digest(downloaded)===receipt.sha256&&'sha512-'+digest(downloaded,'sha512')===receipt.integrity,'SERVER_PUBLIC_DOWNLOAD_INTEGRITY');auditPublicationTar(downloaded,{sourceRoot});
   receipt.published=true;receipt.registryDownloadVerified=true;receipt.reconciled=true;fs.writeFileSync(file,JSON.stringify(receipt,null,2),{mode:0o600});console.log(JSON.stringify(receipt));return;
  }finally{fs.rmdirSync(lease);}
 }
 const admitted=await require(path.join(sourceRoot,'scripts/staging/source.cjs')).verifyStagingSource(sourceRoot,{AGLIT_STAGING_QUALIFICATION_REF:'refs/heads/dev-swarm',AGLIT_STAGING_QUALIFICATION_COMMIT:values.source});
 need(admitted.sourceSha===values.source,'SERVER_SOURCE_CHANGED');
 const manifest=require(path.join(sourceRoot,'scripts/staging/runtime.cjs')).manifestAt(artifact);
 need(manifest.sourceSha===values.source&&manifest.qualificationOnly===true,'SERVER_QUALIFICATION_SOURCE_REQUIRED');
 const input=path.join(artifact,'server.tgz');auditPublicationTar(input,{sourceRoot});
 const parent=path.join(os.homedir(),'.aglit-ai/pipelines/server-staging-npm');
 fs.mkdirSync(parent,{recursive:true,mode:0o700});
 const lease=path.join(parent,'publication.lock');fs.mkdirSync(lease,{mode:0o700});
 let config;
 try{
  const current=await metadata(),protectedTags={latest:current?.['dist-tags']?.latest,canary:current?.['dist-tags']?.canary};
  const original=JSON.parse(spawnSync('/usr/bin/tar',['-xOzf',input,'package/package.json'],{encoding:'utf8'}).stdout);
  need(original.name==='@aglit-ai/server','SERVER_PACKAGE_IDENTITY');
  const base=/^[0-9]+[.][0-9]+[.][0-9]+/.exec(original.version)?.[0];need(base,'SERVER_PACKAGE_VERSION');
  const version=base+'-staging.g'+values.source.slice(0,12),directory=path.join(parent,version),publication=path.join(directory,'package');
  fs.mkdirSync(directory,{mode:0o700});fs.mkdirSync(publication,{mode:0o700});
  for(const name of allowedFiles){const result=spawnSync('/usr/bin/tar',['-xOzf',input,'package/'+name],{maxBuffer:128*1024*1024});need(result.status===0,'SERVER_PACKAGE_MEMBER_READ');const target=path.join(publication,name);fs.mkdirSync(path.dirname(target),{recursive:true,mode:0o700});fs.writeFileSync(target,result.stdout,{flag:'wx',mode:name==='dist/cli.cjs'?0o755:0o644});}
  const published={...original,version,aglitSourceCommit:values.source};delete published.private;delete published.scripts;delete published.devDependencies;
  fs.writeFileSync(path.join(publication,'package.json'),JSON.stringify(published,null,2)+'\n',{mode:0o644});
  const classification=JSON.parse(fs.readFileSync(path.join(publication,'dist/build-classification.json'),'utf8'));need(classification.qualificationOnly===true,'SERVER_STAGING_CLASSIFICATION');
  config=path.join(directory,'npmrc');const globalConfig=path.join(directory,'global.npmrc'),home=path.join(directory,'home');fs.mkdirSync(home,{mode:0o700});
  fs.writeFileSync(config,'registry='+registry+'\n',{mode:0o600});fs.writeFileSync(globalConfig,'',{mode:0o600});
  const env={PATH:process.env.PATH,HOME:home,NO_COLOR:'1',NPM_CONFIG_USERCONFIG:config,NPM_CONFIG_GLOBALCONFIG:globalConfig,NPM_CONFIG_CACHE:path.join(parent,'npm-cache'),NPM_CONFIG_REGISTRY:registry};
  const npm=require('../../../scripts/deploy/npm-publishing-client.cjs').entry(path.join(root,'packages/cli'));
  function run(args){const result=spawnSync(process.execPath,[npm,...args,'--logs-max=0'],{cwd:publication,env,encoding:'utf8',maxBuffer:4*1024*1024,timeout:180000});need(!result.error&&result.status===0,'SERVER_NPM_COMMAND_FAILED');return result.stdout;}
  const packed=JSON.parse(run(['pack','--ignore-scripts','--json','--pack-destination',directory]));need(packed.length===1&&packed[0].filename==='aglit-ai-server-'+version+'.tgz','SERVER_PACK_BINDING');
  const tar=path.join(directory,packed[0].filename);auditPublicationTar(tar,{sourceRoot});
  const integrity='sha512-'+digest(tar,'sha512');need(integrity===packed[0].integrity,'SERVER_PACK_INTEGRITY');
  const receipt={version:1,name:'@aglit-ai/server',packageVersion:version,tag:'staging',sourceCommit:values.source,integrity,sha256:digest(tar),protectedTags,published:false};
  fs.writeFileSync(path.join(directory,'publication.json'),JSON.stringify(receipt,null,2),{mode:0o600});
  if(!values.publish){console.log(JSON.stringify(receipt));return;}
  if(current?.versions?.[version]){companyMetadata(current,version,integrity,protectedTags);throw Error('SERVER_EXISTING_VERSION_REQUIRES_RECONCILIATION');}
  await require('../../../scripts/deploy/npm-desktop-runtime-release.cjs').publisherReady();
  const secrets=require('../../../scripts/dev/deployer-secrets.cjs'),before=secrets.describeSecret('npm-publish-token'),token=secrets.readSecretText('npm-publish-token');
  need(/^npm_[A-Za-z0-9_]{20,1000}$/.test(token),'SERVER_PUBLISH_CREDENTIAL');
  fs.appendFileSync(config,'//registry.npmjs.org/:_authToken='+token+'\n');
  need(JSON.stringify(before)===JSON.stringify(secrets.describeSecret('npm-publish-token')),'SERVER_PUBLISH_CREDENTIAL_CHANGED');
  fs.writeFileSync(path.join(directory,'publication-intent.json'),JSON.stringify({...receipt,attempted:true}),{flag:'wx',mode:0o600});
  run(['publish','.','--ignore-scripts','--access','public','--tag','staging','--registry',registry,'--json']);
  fs.writeFileSync(config,'registry='+registry+'\n',{mode:0o600});
  receipt.accepted=true;fs.writeFileSync(path.join(directory,'publication.json'),JSON.stringify(receipt,null,2),{mode:0o600});
  for(let i=0;i<40;i++){
   const value=await metadata();
   if(value?.versions?.[version]){
    const item=companyMetadata(value,version,integrity,protectedTags),url=new URL(item.dist.tarball);need(url.origin==='https://registry.npmjs.org'&&!url.username&&!url.password,'SERVER_PUBLIC_ARCHIVE_ORIGIN');
    const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(30000)});need(response.ok,'SERVER_PUBLIC_DOWNLOAD_FAILED');
    const file=path.join(directory,'registry-download.tgz');fs.writeFileSync(file,Buffer.from(await response.arrayBuffer()),{mode:0o600});
    need('sha512-'+digest(file,'sha512')===integrity,'SERVER_PUBLIC_DOWNLOAD_INTEGRITY');auditPublicationTar(file,{sourceRoot});
    receipt.published=true;receipt.registryDownloadVerified=true;fs.writeFileSync(path.join(directory,'publication.json'),JSON.stringify(receipt,null,2),{mode:0o600});console.log(JSON.stringify(receipt));return;
   }
   await new Promise(resolve=>setTimeout(resolve,15000));
  }
  throw Error('SERVER_REGISTRY_SCAN_PENDING');
 }finally{if(config)fs.writeFileSync(config,'registry='+registry+'\n',{mode:0o600});fs.rmdirSync(lease);}
}
main().catch(error=>{console.error(/^SERVER_[A-Z_]+$/.test(error.message)?error.message:'SERVER_STAGING_PUBLICATION_STOPPED; values withheld');process.exitCode=1});
