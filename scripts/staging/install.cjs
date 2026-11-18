#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const {manifestAt,privateJson,ORIGIN,digest}=require('./runtime.cjs');
const state=path.join(os.homedir(),'.aglit-ai/staging');
function run(args){return execFileSync('/bin/launchctl',args,{stdio:'pipe',timeout:15000});}
async function completeWhenReady(port,sourceSha,artifactSha256,complete){
 const deadline=Date.now()+30000;
 while(Date.now()<deadline){
  let ready=false;
  try{const response=await fetch('http://127.0.0.1:'+port+'/__aglit_staging_revision',{signal:AbortSignal.timeout(2000)});const result=await response.json();
   ready=response.ok&&result.sourceSha===sourceSha&&result.artifactSha256===artifactSha256;
  }catch{/* Only health transport/response failures are retryable here. */}
  if(ready){complete();return true;}
  await new Promise(resolve=>setTimeout(resolve,500));
 }
 return false;
}
async function install(){
 if(process.platform!=='darwin')throw Error('Original macOS staging host required');
 const host=privateJson(path.join(state,'host.json'));
 const uuid=execFileSync('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],{encoding:'utf8'}).match(/"IOPlatformUUID" = "([A-F0-9-]+)"/)?.[1];
 if(host.hardwareUuid!==uuid)throw Error('Staging target original hardware identity differs');
 const artifact=manifestAt(__dirname);
 const args=process.argv.slice(2);if(args.length!==2)throw Error('Explicit original transfer owner and binding digest required');
 const custody=require('./transfer-custody.cjs').createCustody();
 custody.claim(state,args[0],args[1],artifact.sourceSha,digest(path.join(__dirname,'manifest.json')));
 const current=path.join(state,'current'),slots=path.join(state,'releases');
 fs.mkdirSync(slots,{recursive:true,mode:0o700});
 const lock=path.join(state,'candidate.lock');
 // Exclusive creation keeps the deployed candidate reserved until acceptance
 // closes its lease. Never archive or replace another candidate implicitly.
 custody.candidate(state,args[0],args[1]);
 fs.writeFileSync(path.join(lock,'owner.json'),JSON.stringify({version:1,sourceSha:artifact.sourceSha,artifactSha256:digest(path.join(__dirname,'manifest.json')),transferOwner:args[0],createdAt:new Date().toISOString()}),{mode:0o600});
 const previous=fs.existsSync(current)?fs.realpathSync(current):null;
 const next=path.join(slots,previous===path.join(slots,'a')?'b':'a');
 if(fs.existsSync(next)){
  if(fs.realpathSync(next)!==next||path.dirname(next)!==slots)throw Error('Original inactive staging slot required');
  fs.rmSync(next,{recursive:true});
 }
 fs.cpSync(__dirname,next,{recursive:true,errorOnExist:true});manifestAt(next);
 const installRoot=path.join(state,'server-install-'+path.basename(next));
 if(fs.existsSync(installRoot)){
  if(fs.realpathSync(installRoot)!==installRoot||path.dirname(installRoot)!==state)throw Error('Original inactive server installation required');
  fs.rmSync(installRoot,{recursive:true});
 }
 fs.mkdirSync(installRoot,{mode:0o700});
 fs.writeFileSync(path.join(installRoot,'package.json'),JSON.stringify({name:'aglit-staging-server-install',version:'1.0.0',private:true}),{mode:0o600});
 const npm=path.join(path.dirname(process.execPath),'npm');
 const userConfig=path.join(installRoot,'user.npmrc'),globalConfig=path.join(installRoot,'global.npmrc');
 fs.writeFileSync(userConfig,'',{mode:0o600});fs.writeFileSync(globalConfig,'',{mode:0o600});
 const environment={HOME:os.homedir(),PATH:path.dirname(process.execPath)+':/opt/homebrew/bin:/usr/bin:/bin',NPM_CONFIG_USERCONFIG:userConfig,NPM_CONFIG_GLOBALCONFIG:globalConfig,NPM_CONFIG_CACHE:path.join(os.homedir(),'.npm'),NO_COLOR:'1'};
 execFileSync(npm,['install','--ignore-scripts','--no-audit','--no-fund','--package-lock=true',path.join(next,'server.tgz')],{cwd:installRoot,env:environment,stdio:'inherit',timeout:600000});
 const installed=path.join(installRoot,'node_modules/@aglit-ai/server');
 if(fs.realpathSync(installed)!==installed||JSON.parse(fs.readFileSync(path.join(installed,'package.json'),'utf8')).name!=='@aglit-ai/server')throw Error('Actual installed server package required');
 const members=execFileSync('/usr/bin/tar',['-tzf',path.join(next,'server.tgz')],{encoding:'utf8',maxBuffer:1024*1024}).trim().split('\n');
 const packageFiles={};
 for(const member of members){
  if(!member.startsWith('package/')||member.split('/').some(part=>!part||part==='.'||part==='..'))throw Error('Audited regular package member required');
  const relative=member.slice('package/'.length);if(packageFiles[relative])throw Error('Duplicate package member');
  const file=path.join(installed,relative),stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.isSymbolicLink()||fs.realpathSync(file)!==file)throw Error('Original regular installed package file required');
  const expected=require('node:crypto').createHash('sha256').update(execFileSync('/usr/bin/tar',['-xOzf',path.join(next,'server.tgz'),member],{maxBuffer:128*1024*1024})).digest('hex');
  if(digest(file)!==expected)throw Error('Installed server bytes differ from audited archive');packageFiles[relative]=expected;
 }
 const classification=JSON.parse(fs.readFileSync(path.join(installed,'dist/build-classification.json'),'utf8'));
 if(classification.qualificationOnly!==true)throw Error('Nonpublished staging qualification package required');
 fs.writeFileSync(path.join(installRoot,'installation.json'),JSON.stringify({version:1,sourceSha:artifact.sourceSha,artifactSha256:digest(path.join(next,'manifest.json')),packageSha256:digest(path.join(next,'server.tgz')),lockSha256:digest(path.join(installRoot,'package-lock.json')),packageFiles,qualificationOnly:true}),{mode:0o600});
 execFileSync(process.execPath,[path.join(installed,'dist/cli.cjs'),'check','--probe-auth','--config',path.join(state,'serverconfig.json'),'--state-dir',path.join(state,'server'),'--secrets-file',path.join(state,'auth.env')],{cwd:installRoot,env:environment,stdio:'inherit',timeout:60000});

 const temp=current+'.next';if(fs.existsSync(temp))throw Error('Unfinished staging activation requires inspection');
 fs.symlinkSync(next,temp);fs.renameSync(temp,current);
 const label='ai.aglit.staging.api',plist=path.join(os.homedir(),'Library/LaunchAgents',label+'.plist');
 const xml=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
 fs.writeFileSync(plist,`<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>Label</key><string>${label}</string><key>ProgramArguments</key><array><string>${xml(process.execPath)}</string><string>${xml(path.join(current,'runtime.cjs'))}</string><string>${xml(current)}</string></array><key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>10</integer><key>StandardOutPath</key><string>${xml(path.join(state,'api.log'))}</string><key>StandardErrorPath</key><string>${xml(path.join(state,'api-error.log'))}</string></dict></plist>`,{mode:0o600});
 const domain=`gui/${process.getuid()}`;
 try{run(['print',domain+'/'+label]);run(['kickstart','-k',domain+'/'+label]);}catch{run(['bootstrap',domain,plist]);}
 const artifactSha256=digest(path.join(__dirname,'manifest.json'));
 if(await completeWhenReady(host.port,artifact.sourceSha,artifactSha256,()=>custody.complete(state,args[0],args[1],artifact.sourceSha,artifactSha256))){
  const intake=path.join(state,'incoming','transfers',args[0]);
  if(__dirname===path.join(intake,'artifact')){
   try{fs.rmSync(intake,{recursive:true});}
   catch(error){console.warn('Could not retire installed Staging intake: '+error.code);}
  }
  console.log('Staging activated '+artifact.sourceSha+'; candidate lease remains held for acceptance');return;
 }
 if(previous){fs.symlinkSync(previous,temp);fs.renameSync(temp,current);run(['kickstart','-k',domain+'/'+label]);}
 throw Error('Staging candidate did not become ready; preserved candidate lease for inspection'+(previous?' and restored prior artifact':''));
}
module.exports={completeWhenReady};
if(require.main===module)install().catch(e=>{console.error(e.message);process.exitCode=1;});
