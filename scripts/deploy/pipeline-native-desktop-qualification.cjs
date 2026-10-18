'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
/** Private native prerequisite probe; no build, signing, credential publication or job claim. */
function nativeDesktopQualification(channel){
 if(process.platform!=='darwin'||process.arch!=='arm64'||!['builds','commands'].includes(channel))return null;
 const configPath=process.env.AGLIT_PIPELINE_RUNNER_CONFIG,file=process.env.AGLIT_PIPELINE_LISTENER_HANDOFF;
 if(!configPath||!file)return null;
 const config=JSON.parse(fs.readFileSync(configPath,'utf8')),kind=channel==='builds'?'build':'commands';
 // Connection construction precedes acknowledgement. Spawn no native probes
 // until BOTH original handoff files have verified the same frozen profile.
 if(!require('./pipeline-listener-update.cjs').listenerHandoffPairReady({config,configPath,kind}))return null;
 const handoff=JSON.parse(fs.readFileSync(file,'utf8')),p=handoff.plan;
 if(p.deviceId!=='6274c588cc041450'||p.physicalHost!=='allens-macbook-pro.tailnet.ts.net'||p.configurationSha256!==hash(fs.readFileSync(configPath)))return null;
 const native=(exe,args)=>execFileSync(exe,args,{encoding:'utf8',timeout:5000,stdio:['ignore','pipe','ignore'],maxBuffer:128000}).trim();
 const birthDigest=hash(native('/bin/ps',['-p',String(process.pid),'-o','lstart=']));
 // Only the actual successor acknowledged by the backend may advertise its
 // ticket. A later launchd restart stays authenticated but unqualified, leaving
 // the canonical paired updater available instead of sending a rejected proof.
 if(!require('./pipeline-listener-update.cjs').listenerHandoffProcessReady({file,planDigest:handoff.planDigest,birthDigest}))return null;
 const keyPath=config.runtimeRelease?.signingKeyPath;if(typeof keyPath!=='string'||!path.isAbsolute(keyPath))return null;
 const st=fs.lstatSync(keyPath);if(!st.isFile()||st.isSymbolicLink()||st.mode&0o077||st.uid!==process.getuid()||st.size>16000)return null;
 if(crypto.createPrivateKey(fs.readFileSync(keyPath)).asymmetricKeyType!=='ed25519')return null;
 const identities=native('/usr/bin/security',['find-identity','-v','-p','codesigning']);
 if(!/"Developer ID Application: Aglit AI, Inc\. \(8DVJD3J343\)"/.test(identities))return null;
 if(!path.isAbsolute(native('/usr/bin/xcrun',['--find','clang'])))return null;
 for(const relative of ['scripts/deploy/pipeline-archive-candidate.cjs','scripts/deploy/pipeline-managed-runtime.cjs','packages/desktop-app/scripts/deploy.js'])if(!fs.statSync(path.join(p.sourceRoot,relative)).isFile())return null;
 const checkedAt=require('./pipeline-listener-update.cjs').listenerHandoffCheckedAt({file,planDigest:handoff.planDigest,birthDigest});
 if(checkedAt===null)return null;
 return {ticket:handoff.ticket,proof:{version:1,platform:'mac',producer:'managed-shell-v1',jobId:p.jobId,source:p.source,configurationDigest:p.configurationSha256,planDigest:handoff.planDigest,pid:process.pid,birthDigest,checkedAt}};
}
module.exports={nativeDesktopQualification};
