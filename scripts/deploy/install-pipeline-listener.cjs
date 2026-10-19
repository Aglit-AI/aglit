#!/usr/bin/env node
'use strict';
// Run on Agle's managed guest from the reviewed release checkout.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {resolveCloudflareDeployToken}=require('./cloudflare-deploy-auth.cjs');
(async()=>{
 if(process.platform!=='darwin'||!fs.existsSync('/Library/LaunchDaemons/com.cirruslabs.tart-guest-agent.plist')&&!execFileSync('pgrep',['-f','[t]art-guest-agent'],{encoding:'utf8'}).trim())throw Error('Install only inside the managed Mac guest');
 const repo=path.resolve(__dirname,'../..'),state=path.join(os.homedir(),'.aglit-ai/pipeline');
 const configPath=path.join(state,'config.json'),agents=path.join(os.homedir(),'Library/LaunchAgents');
 const present=file=>{try{fs.lstatSync(file);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}};
 // This bootstrap is fresh-install only. Reject before release copies, config,
 // credentials or remote writes can reset the original artifact/retention root.
 if(present(configPath)||['proxy','build','commands','inventory'].some(name=>present(path.join(agents,'ai.aglit.pipeline.'+name+'.plist'))))throw Error('Existing pipeline profile or listener is protected; use the supported listener update instead of bootstrap');
 const registry=JSON.parse(fs.readFileSync(path.join(repo,'packages/pipeline-app/data/managed-device-registry.json')));
 const key=crypto.createPublicKey(fs.readFileSync(path.join(os.homedir(),'Library/Application Support/Aglit AI/app-rsa-key.pem'))).export({type:'spki',format:'der'});
 if(crypto.createHash('sha256').update(key).digest('hex')!==registry.find(d=>d.deviceId==='6274c588cc041450')?.deviceIdentity?.publicKeyFingerprint)throw Error('Agle guest identity mismatch');
 fs.mkdirSync(state,{recursive:true,mode:0o700});fs.chmodSync(state,0o700);
 const revision=execFileSync('git',['rev-parse','HEAD'],{cwd:repo,encoding:'utf8'}).trim();
 const release=path.join(state,'releases',revision);fs.mkdirSync(release,{recursive:true,mode:0o700});
 for(const name of ['pipeline-runner.cjs','pipeline-runner-connection.cjs','pipeline-artifact-retention.cjs','pipeline-bounded-log.cjs','pipeline-maintenance-bundle.cjs','pipeline-build-workspace.cjs','pipeline-guest-control.cjs','pipeline-artifacts.cjs','pipeline-archive-candidate.cjs','clone-controller-app.py','clone-pipeline-archive.py','pipeline-pnpm-import.cjs','pipeline-pnpm-native-sharing.py','pipeline-retention-cadence.cjs','pipeline-release-admission.cjs','pipeline-private-proxy.cjs'])fs.copyFileSync(path.join(__dirname,name),path.join(release,name));
 const credentials={};for(const name of ['PIPELINE_BUILD_TOKEN','PIPELINE_RUNNER_TOKEN','PIPELINE_INGRESS_TOKEN']){
  const file=path.join(state,name);if(!fs.existsSync(file))fs.writeFileSync(file,crypto.randomBytes(32).toString('hex'),{mode:0o600,flag:'wx'});fs.chmodSync(file,0o600);credentials[name]=fs.readFileSync(file,'utf8').trim();
 }
 const config={repo,operatorConfigRoot:'/Users/admin/Projects/aglit-ai',stateDirectory:state,artifactDirectory:path.join(state,'artifacts'),minimumBuildFreeBytes:25000000000,githubExecutable:'/opt/homebrew/bin/gh',privateOrigin:'https://agle.tailnet.ts.net',ingressCredentialPath:path.join(state,'PIPELINE_INGRESS_TOKEN'),buildCredentialPath:path.join(state,'PIPELINE_BUILD_TOKEN'),commandCredentialPath:path.join(state,'PIPELINE_RUNNER_TOKEN'),devices:{}};
 const squad=['17c125cde5b5f413','6274c588cc041450','9ebc83c5d85d7b0e','ecc0ab8810cb1ebf'];
 for(const id of squad){const d=registry.find(d=>d.deviceId===id&&d.rolloutEnabled);if(!d)throw Error('Squad registration missing');
  config.devices[id]=id==='6274c588cc041450'?{transport:'local',guestDns:d.dns,physicalHost:d.rolloutHostDns,sshUser:'admin',nodeExecutable:process.execPath}:d.platform==='mac'?{transport:'tart',physicalHost:d.rolloutHostDns||d.dns,vmName:d.vmName,sshUser:'aglit',nodeExecutable:'/opt/homebrew/bin/node'}:{transport:'hyper-v',physicalHost:d.rolloutHostDns||d.dns,vmName:d.vmName,sshUser:'shiki',nodeExecutable:'C:\\Program Files\\nodejs\\node.exe'};
 }
 // Atomic creation also protects a profile installed after the initial check.
 fs.writeFileSync(configPath,JSON.stringify(config,null,2),{mode:0o600,flag:'wx'});
 const token=resolveCloudflareDeployToken();const base='https://api.cloudflare.com/client/v4/accounts/8ccd8a0c0c37fbe50594937c55680004/workers/scripts/aglit-public-api/secrets';
 const response=await fetch(base,{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(20000)});const current=await response.json();if(!response.ok||!current.success)throw Error('Worker secret inspection failed');
 for(const [name,value]of Object.entries(credentials)){
  if(current.result.some(s=>s.name===name)&&!process.argv.includes('--reuse-secrets'))throw Error('Existing pipeline secret requires explicit reconciliation');
  const r=await fetch(base,{method:'PUT',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({name,text:value,type:'secret_text'}),signal:AbortSignal.timeout(20000)});const result=await r.json();if(!r.ok||!result.success)throw Error('Worker credential provisioning failed for '+name);
 }
 const xml=s=>String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');fs.mkdirSync(agents,{recursive:true});
 for(const [name,mode]of [['proxy','private-proxy'],['build','listen-builds'],['commands',''],['inventory','watch']]){
  const label='ai.aglit.pipeline.'+name,file=path.join(agents,label+'.plist');
  if(fs.existsSync(file))throw Error('Existing listener installation must be reconciled before replacement');
  const args=[process.execPath,path.join(release,mode==='private-proxy'?'pipeline-private-proxy.cjs':'pipeline-runner.cjs'),...(mode&&mode!=='private-proxy'?[mode]:[])];
  fs.writeFileSync(file,`<?xml version="1.0"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>Label</key><string>${label}</string><key>ProgramArguments</key><array>${args.map(a=>'<string>'+xml(a)+'</string>').join('')}</array><key>EnvironmentVariables</key><dict><key>AGLIT_PIPELINE_RUNNER_CONFIG</key><string>${xml(configPath)}</string><key>PATH</key><string>/Users/admin/.local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin</string></dict><key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>30</integer><key>Nice</key><integer>10</integer><key>StandardOutPath</key><string>${xml(path.join(state,name+'.log'))}</string><key>StandardErrorPath</key><string>${xml(path.join(state,name+'.log'))}</string></dict></plist>`,{mode:0o600});
  execFileSync('launchctl',['bootstrap','gui/'+process.getuid(),file],{stdio:'pipe'});
 }
 const tailscale='/Applications/Tailscale.app/Contents/MacOS/Tailscale';
 const serve=JSON.parse(execFileSync(tailscale,['serve','status','--json'],{encoding:'utf8'}));
 if(Object.keys(serve).length)throw Error('Existing Tailscale Serve configuration requires reconciliation');
 execFileSync(tailscale,['serve','--bg','--https=443','http://127.0.0.1:18766'],{stdio:'pipe',timeout:30000});
 console.log(JSON.stringify({installed:true,revision,devices:squad,services:['proxy','build','commands','inventory'],privateOrigin:config.privateOrigin}));
})().catch(error=>{console.error(String(error.message).slice(0,500));process.exitCode=1;});
