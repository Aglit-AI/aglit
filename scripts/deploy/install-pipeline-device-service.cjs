#!/usr/bin/env node
'use strict';
// One new sidecar on the original device. Existing native listeners and proxy
// keep their selectors and ownership; this starts with no execution authority.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{execFileSync}=require('node:child_process');
const {privateDirectory,regular,atomic}=require('./pipeline-device-files.cjs');
const {buildDeviceEngine}=require('./pipeline-device-build.cjs');
async function main(){
 if(process.argv.length!==2)throw Error('No service installation overrides supported');
 const root=path.resolve(__dirname,'../..'),configPath=process.env.AGLIT_PIPELINE_RUNNER_CONFIG,config=JSON.parse(regular(configPath));
 const source=require('./pipeline-listener-update.cjs').verifyUpdaterProfile({root,config,configPath});
 const proxyFile=path.join(os.homedir(),'Library/LaunchAgents/ai.aglit.pipeline.proxy.plist'),proxy=JSON.parse(execFileSync('/usr/bin/plutil',['-convert','json','-o','-','-'],{input:regular(proxyFile,128000,false),encoding:'utf8',timeout:5000,maxBuffer:128000}));
 const proxyScript=path.join(root,'scripts/deploy/pipeline-private-proxy.cjs');
 if(proxy.Label!=='ai.aglit.pipeline.proxy'||proxy.ProgramArguments?.length!==2||proxy.ProgramArguments[1]!==proxyScript||fs.realpathSync(proxy.ProgramArguments[0])!==fs.realpathSync(process.execPath)||proxy.EnvironmentVariables?.AGLIT_PIPELINE_RUNNER_CONFIG!==configPath||proxy.EnvironmentVariables?.AGLIT_PIPELINE_NATIVE_RECOVERY_SOURCE!==root)throw Error('Install the matching original private bridge through its supported source-only workflow first');
 const selected=execFileSync('/bin/launchctl',['print','gui/'+process.getuid()+'/ai.aglit.pipeline.proxy'],{encoding:'utf8',timeout:5000,maxBuffer:128000}),proxyPid=Number(selected.match(/^\s*pid = (\d+)\s*$/m)?.[1]);
 if(!Number.isSafeInteger(proxyPid)||proxyPid<2||!execFileSync('/bin/ps',['-p',String(proxyPid),'-o','command='],{encoding:'utf8',timeout:5000,maxBuffer:32768}).includes(proxyScript)||!execFileSync('/usr/sbin/lsof',['-nP','-a','-p',String(proxyPid),'-iTCP:18766','-sTCP:LISTEN','-Fn'],{encoding:'utf8',timeout:5000,maxBuffer:32768}).split('\n').includes('n127.0.0.1:18766'))throw Error('Original private bridge readiness is unconfirmed');
 const label='ai.aglit.pipeline.service',selector=path.join(os.homedir(),'Library/LaunchAgents',label+'.plist');
 if(fs.existsSync(selector))throw Error('Existing original device service is protected; inspect its current owner');
 const leaseRoot=path.join(os.homedir(),'.aglit-ai/deploy/aglit-ai/.deploy-locks'),owner=JSON.parse(regular(path.join(leaseRoot,'build.lease/owner.json'),32768,false));
 if(owner.pid!==process.ppid||owner.family!=='build'||owner.label!=='pipeline-device-service-install'||Number(process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID)!==process.ppid||!execFileSync('/bin/ps',['-p',String(process.ppid),'-o','args='],{encoding:'utf8',timeout:5000,maxBuffer:32768}).includes(path.join(root,'scripts/deploy/with-heavy-deploy-lease.js')))throw Error('Original machine-heavy installation lease required');
 const directory=privateDirectory(path.join(config.stateDirectory,'device-service'),true),compiler=privateDirectory(path.join(directory,'compiler'),true);
 const compilerSpec={private:true,dependencies:{esbuild:'0.27.7'}},packageFile=path.join(compiler,'package.json');
 if(fs.existsSync(packageFile)){if(JSON.stringify(JSON.parse(regular(packageFile)))!==JSON.stringify(compilerSpec))throw Error('Original compiler inputs changed');}
 else atomic(packageFile,compilerSpec);
 execFileSync('npm',['install','--prefix',compiler,'--ignore-scripts','--no-audit','--no-fund','--package-lock=false'],{timeout:180000,maxBuffer:32768,stdio:['ignore','pipe','pipe']});
 const bundle=await buildDeviceEngine({root,config,source,directory});
 if(fs.existsSync(path.join(directory,'installation.json')))throw Error('Original service installation evidence already exists; preserve it');
 atomic(path.join(directory,'installation.json'),{version:1,source,bundle:bundle.file,sha256:bundle.sha256});
 const xml=value=>value.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
 const args=[process.execPath,path.join(root,'scripts/deploy/pipeline-device-service.cjs')];
 const plist=`<?xml version="1.0"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>Label</key><string>${label}</string><key>ProgramArguments</key><array>${args.map(v=>'<string>'+xml(v)+'</string>').join('')}</array><key>EnvironmentVariables</key><dict><key>AGLIT_PIPELINE_RUNNER_CONFIG</key><string>${xml(configPath)}</string><key>AGLIT_PIPELINE_DEVICE_ENGINE_SOURCE_ROOT</key><string>${xml(root)}</string><key>PATH</key><string>/opt/homebrew/bin:/Users/admin/.hermes/node/bin:/usr/bin:/bin:/usr/sbin:/sbin</string></dict><key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>30</integer><key>Nice</key><integer>10</integer><key>StandardOutPath</key><string>${xml(path.join(directory,'service.log'))}</string><key>StandardErrorPath</key><string>${xml(path.join(directory,'service.log'))}</string></dict></plist>`;
 fs.writeFileSync(selector,plist,{mode:0o600,flag:'wx'});
 execFileSync('/bin/launchctl',['bootstrap','gui/'+process.getuid(),selector],{timeout:15000,stdio:'pipe'});
 console.log(JSON.stringify({installed:true,source,deviceId:'6274c588cc041450',physicalHost:'allens-macbook-pro.tailnet.ts.net',executionAuthority:false}));
}
main().catch(()=>{console.error('Original Pipeline service installation requires inspection; existing ownership preserved');process.exitCode=1;});
