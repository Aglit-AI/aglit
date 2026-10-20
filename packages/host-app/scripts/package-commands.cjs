#!/usr/bin/env node
'use strict';
// One native build; deploy publishes those exact bytes through the existing verified publisher.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync,spawnSync}=require('node:child_process');
const {packageVersion}=require('../../../scripts/deploy/package-release-version.cjs');
const {assetNames}=require('../../../scripts/deploy/github-package-contract.cjs');
const root=path.resolve(__dirname,'../../..'),state=path.join(root,'.deploy-state/host-app-package.json');
const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
const platform=process.platform==='darwin'&&process.arch==='arm64'?'mac':process.platform==='win32'&&process.arch==='x64'?'win':null;
async function assets(directory,version){
 const rows=[];
 for(const name of assetNames(version,platform,'host-app')){
  const file=path.join(directory,name),stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1)throw Error('Exact built Host assets required');
  const hash=crypto.createHash('sha256');
  for await(const chunk of fs.createReadStream(file))hash.update(chunk);
  rows.push({name,size:stat.size,sha256:hash.digest('hex')});
 }
 return rows;
}
async function main(){
 const args=process.argv.slice(2).filter(arg=>arg!=='--');
 if(args.length===1&&args[0]==='--help'){
  console.log('build: native customer release using existing baseline/factory/restore/signing inputs; deploy: publish that exact build to the public GitHub release repository. CD uses the shared monotonic release version. Optional --channel canary|stable (default stable), Required stages deploy:canary, deploy:verify-canary, deploy, deploy:verify-production use the same saved build; verify stages require actual cohort/runtime/tool proof. Optional --windows-signing-policy signed|unsigned-user-accepted.');
  return;
 }
 const options={};
 for(let i=1;i<args.length;i+=2){
  const key=args[i],value=args[i+1];
  if(!['--channel','--windows-signing-policy'].includes(key)||Object.hasOwn(options,key)||!value)throw Error('Use optional --channel canary|stable and --windows-signing-policy.');
  options[key]=value;
 }
 if(!platform||!['build','deploy','verify-canary','verify-production'].includes(args[0]))throw Error('Use build, deploy, verify-canary or verify-production on native Mac ARM64 or Windows x64.');
 const verificationChannel=args[0]==='verify-canary'?'canary':args[0]==='verify-production'?'stable':null;
 const channel=options['--channel']??verificationChannel??'stable';
 if(!['canary','stable'].includes(channel)||verificationChannel&&channel!==verificationChannel)throw Error('Use the required canary or stable verification channel.');
 const policy=options['--windows-signing-policy']??process.env.AGLIT_GITHUB_WINDOWS_SIGNING_POLICY??'signed';
 if(!['signed','unsigned-user-accepted'].includes(policy)||platform!=='win'&&policy!=='signed')throw Error('Explicit Windows signing policy required');
 const source=git('rev-parse','HEAD');
 if(args[0]==='build'){
  fs.rmSync(state,{force:true});
  const continuous=process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT===source,version=packageVersion(root,'host-app',source,continuous);
  const directory=require('../../../scripts/deploy/build-github-package.cjs').build('host-app',platform,policy);
  const built={source,version,platform,directory,continuous,windowsSigningPolicy:policy,assets:await assets(directory,version)};
  fs.mkdirSync(path.dirname(state),{recursive:true});
  fs.writeFileSync(state,JSON.stringify(built)+'\n',{mode:0o600});
  console.log('Built host-app '+version+': '+directory);
  return;
 }
 if(!fs.existsSync(state))throw Error('Run pnpm run build first in this checkout.');
 const built=JSON.parse(fs.readFileSync(state,'utf8'));
 if(Object.keys(built).sort().join(',')!=='assets,continuous,directory,platform,source,version,windowsSigningPolicy'||
  typeof built.continuous!=='boolean'||built.source!==source||built.version!==packageVersion(root,'host-app',source,built.continuous)||
  built.platform!==platform||built.windowsSigningPolicy!==policy||typeof built.directory!=='string'||!path.isAbsolute(built.directory)||
  JSON.stringify(built.assets)!==JSON.stringify(await assets(built.directory,built.version)))throw Error('Built source/version/platform/policy or artifact bytes changed; run pnpm run build again.');
 if(verificationChannel){
  const verification=spawnSync(process.execPath,[path.join(root,'scripts/deploy/verify-package-release-cohort.cjs'),'--package','host-app','--channel',verificationChannel,'--build-receipt',state],{cwd:root,stdio:'inherit',env:process.env});
  if(verification.error||verification.status!==0)throw Error('Required Host '+verificationChannel+' cohort verification failed; saved build is retained.');
  return;
 }
 const result=spawnSync(process.execPath,[path.join(root,'scripts/deploy/github-package-release.cjs'),'host-app','--mode','deploy','--channel',channel,'--platform',platform,'--release-dir',built.directory,'--source',source,'--version',built.version,'--windows-signing-policy',policy],{cwd:root,stdio:'inherit',env:process.env});
 if(result.error||result.status!==0)throw Error('Host publication failed ('+(result.status??'start failure')+')');
}
void main().catch(error=>{console.error(error.message);process.exitCode=1;});
