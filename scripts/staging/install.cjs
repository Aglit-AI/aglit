#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const {manifestAt,privateJson,ORIGIN,digest}=require('./runtime.cjs');
const state=path.join(os.homedir(),'.aglit-ai/staging');
function run(args){return execFileSync('/bin/launchctl',args,{stdio:'pipe',timeout:15000});}
async function install(){
 if(process.platform!=='darwin')throw Error('Original macOS staging host required');
 const host=privateJson(path.join(state,'host.json'));
 const uuid=execFileSync('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],{encoding:'utf8'}).match(/"IOPlatformUUID" = "([A-F0-9-]+)"/)?.[1];
 if(host.hardwareUuid!==uuid)throw Error('Staging target original hardware identity differs');
 const artifact=manifestAt(__dirname);
 if(fs.readFileSync(path.join(state,'transfer.lock/source'),'utf8')!==artifact.sourceSha)throw Error('Staging transfer owner differs');
 const current=path.join(state,'current'),slots=path.join(state,'releases');
 fs.mkdirSync(slots,{recursive:true,mode:0o700});
 const lock=path.join(state,'candidate.lock');fs.mkdirSync(lock,{mode:0o700});
 fs.writeFileSync(path.join(lock,'owner.json'),JSON.stringify({version:1,sourceSha:artifact.sourceSha,artifactSha256:digest(path.join(__dirname,'manifest.json')),createdAt:new Date().toISOString()}),{mode:0o600});
 const previous=fs.existsSync(current)?fs.realpathSync(current):null;
 const next=path.join(slots,previous===path.join(slots,'a')?'b':'a');
 if(fs.existsSync(next)){
  if(fs.realpathSync(next)!==next||path.dirname(next)!==slots)throw Error('Original inactive staging slot required');
  fs.rmSync(next,{recursive:true});
 }
 fs.cpSync(__dirname,next,{recursive:true,errorOnExist:true});manifestAt(next);
 const temp=current+'.next';if(fs.existsSync(temp))throw Error('Unfinished staging activation requires inspection');
 fs.symlinkSync(next,temp);fs.renameSync(temp,current);
 const label='ai.aglit.staging.api',plist=path.join(os.homedir(),'Library/LaunchAgents',label+'.plist');
 const xml=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
 fs.writeFileSync(plist,`<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>Label</key><string>${label}</string><key>ProgramArguments</key><array><string>${xml(process.execPath)}</string><string>${xml(path.join(current,'runtime.cjs'))}</string><string>${xml(current)}</string></array><key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>10</integer><key>StandardOutPath</key><string>${xml(path.join(state,'api.log'))}</string><key>StandardErrorPath</key><string>${xml(path.join(state,'api-error.log'))}</string></dict></plist>`,{mode:0o600});
 const domain=`gui/${process.getuid()}`;
 try{run(['print',domain+'/'+label]);run(['kickstart','-k',domain+'/'+label]);}catch{run(['bootstrap',domain,plist]);}
 const deadline=Date.now()+30000;
 while(Date.now()<deadline){
  try{const response=await fetch('http://127.0.0.1:'+host.port+'/__aglit_staging_revision',{signal:AbortSignal.timeout(2000)});const result=await response.json();
   if(response.ok&&result.sourceSha===artifact.sourceSha&&result.artifactSha256===digest(path.join(__dirname,'manifest.json'))){fs.unlinkSync(path.join(state,'transfer.lock/source'));fs.rmdirSync(path.join(state,'transfer.lock'));console.log('Staging activated '+artifact.sourceSha+'; candidate lease remains held for acceptance');return;}
  }catch{}
  await new Promise(resolve=>setTimeout(resolve,500));
 }
 if(previous){fs.symlinkSync(previous,temp);fs.renameSync(temp,current);run(['kickstart','-k',domain+'/'+label]);}
 throw Error('Staging candidate did not become ready; preserved candidate lease for inspection'+(previous?' and restored prior artifact':''));
}
if(require.main===module)install().catch(e=>{console.error(e.message);process.exitCode=1;});
