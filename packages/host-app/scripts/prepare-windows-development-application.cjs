#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process');
const root=path.resolve(__dirname,'../../..'),host=path.join(root,'packages/host-app'),desktop=path.join(root,'packages/desktop-app');
const need=v=>{if(!v)throw Error('Clean original local Windows Desktop package required')};
const stamp=s=>[s.dev,s.ino,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');
async function hash(file){const before=fs.lstatSync(file);need(before.isFile()&&!before.isSymbolicLink());const h=crypto.createHash('sha256');for await(const b of fs.createReadStream(file))h.update(b);need(stamp(before)===stamp(fs.lstatSync(file)));return{bytes:before.size,sha256:h.digest('hex'),stamp:stamp(before)};}
let phase='source';
async function main(){
 need(process.platform==='win32'&&process.arch==='x64'&&process.argv.length===4&&process.argv[2]==='--app');
 const app=path.resolve(process.argv[3]),cache=path.join(desktop,'.cache');
 need(path.basename(app)==='win-unpacked'&&path.dirname(path.dirname(app))===cache&&fs.realpathSync(app)===app);
 const source=cp.execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8',windowsHide:true}).trim();
 need(!cp.execFileSync('git',['status','--porcelain'],{cwd:root,encoding:'utf8',windowsHide:true}).trim());
 const info=JSON.parse(fs.readFileSync(path.join(app,'resources/app.asar.unpacked/dist-electron/desktop-app/build-info.json'),'utf8'));
 need(info.gitCommit===source&&info.dirty===false&&/^[a-f0-9]{64}$/.test(info.fingerprint));
 const registry=cp.execFileSync('git',['show',source+':packages/pipeline-app/data/managed-device-registry.json'],{cwd:root,windowsHide:true,maxBuffer:1048576});
 const fleet=require('../../../scripts/deploy/customer-guest-public-fleet.cjs').derivePublicFleetExclusions(registry);
 need(fs.readFileSync(path.join(app,'resources/customer-fleet-public-keys.json')).equals(fleet));
 const esbuild=require(require.resolve('esbuild',{paths:[root,path.join(host,'.dev/tooling')]}));
 const compiled=path.join(host,'.dev/development-baseline-producer.cjs');
 esbuild.buildSync({stdin:{contents:"export {parseCustomerWindowsDevelopmentGuestBaseline,windowsBaselineRelativePath,windowsBaselineFileBytes} from './packages/host-setup-shared/src/contracts/customer-windows-guest-baseline-contract'; export {ensureCustomerWindowsPrivateDirectory} from './packages/host-app/electron/customer-windows-guest-custody';",resolveDir:root},outfile:compiled,bundle:true,platform:'node',format:'cjs',external:['electron']});
 const contract=require(compiled),files=[],pins=[];let total=0;
 async function visit(dir){for(const entry of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
  const file=path.join(dir,entry.name),relative=path.relative(app,file).split(path.sep).join('/'),s=fs.lstatSync(file);
  need(!s.isSymbolicLink()&&fs.realpathSync(file)===file);
  if(s.isDirectory()){await visit(file);continue}need(s.isFile()&&contract.windowsBaselineRelativePath(relative));
  need(contract.windowsBaselineFileBytes(relative,s.size)||(relative==='resources/workspaces/.keep'&&s.size===0));
  const pin=await hash(file);total+=pin.bytes;need(total<=16*1024**3&&files.length<20000);
  files.push({path:relative,bytes:pin.bytes,sha256:pin.sha256});pins.push({file,stamp:pin.stamp});
 }}
 phase='inventory';await visit(app);files.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
 const codex=files.filter(f=>/^resources\/app\.asar\.unpacked\/node_modules\/@openai\/codex(?:-win32-x64)?\/(?:[A-Za-z0-9._-]+\/)*codex\.exe$/.test(f.path));need(codex.length===1);
 const draft={kind:'aglit-development-windows-guest-v1',platform:'win32',arch:'x64',sourceCommit:source,version:info.version,baselineFingerprint:info.fingerprint,bytes:65536,sha256:'0'.repeat(64),launcher:'Aglit AI.exe',supervisor:'resources/app.asar.unpacked/dist-electron/desktop-app/electron/runtime-supervisor.js',codexBinary:codex[0].path,codexSha256:codex[0].sha256,fastGitUpdates:false,files};
 phase='contract';contract.parseCustomerWindowsDevelopmentGuestBaseline(draft);
 const catalog=path.join(host,'.dev/profiles/development-application-v1');await contract.ensureCustomerWindowsPrivateDirectory(catalog);
 const builds=path.join(catalog,'builds');await contract.ensureCustomerWindowsPrivateDirectory(builds);
 const output=path.join(builds,source);await contract.ensureCustomerWindowsPrivateDirectory(output,true);
 phase='archive';
 const archive=path.join(output,'application.zip');
 const ps=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
 const program="$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;Add-Type -AssemblyName System.IO.Compression.FileSystem;[IO.Compression.ZipFile]::CreateFromDirectory($r.source,$r.archive,[IO.Compression.CompressionLevel]::Optimal,$false);[Console]::Write('archived')";
 const env={...process.env};for(const k of Object.keys(env))if(k.toLowerCase()==='psmodulepath')delete env[k];
 need(cp.execFileSync(ps,['-NoProfile','-NonInteractive','-Command',program],{windowsHide:true,input:JSON.stringify({source:app,archive}),encoding:'utf8',env,timeout:15*60*1000,maxBuffer:4096}).trim()==='archived');
 phase='seal';
 for(const pin of pins)need(stamp(fs.lstatSync(pin.file))===pin.stamp);
 const archivePin=await hash(archive),baseline=contract.parseCustomerWindowsDevelopmentGuestBaseline({...draft,bytes:archivePin.bytes,sha256:archivePin.sha256});
 need(!cp.execFileSync('git',['status','--porcelain'],{cwd:root,encoding:'utf8',windowsHide:true}).trim());
 fs.writeFileSync(path.join(output,'baseline.json'),JSON.stringify(baseline),{flag:'wx',mode:0o600});
 const pointer=path.join(catalog,'current.json');if(fs.existsSync(pointer)){const st=fs.lstatSync(pointer);need(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&st.size<1024);const old=JSON.parse(fs.readFileSync(pointer,'utf8'));need(Object.keys(old).sort().join(',')==='kind,sourceCommit'&&old.kind==='aglit-local-development-build-v1'&&/^[a-f0-9]{40}$/.test(old.sourceCommit));}
 const pending=pointer+'.'+crypto.randomUUID();fs.writeFileSync(pending,JSON.stringify({kind:'aglit-local-development-build-v1',sourceCommit:source}),{flag:'wx',mode:0o600});fs.renameSync(pending,pointer);
 console.log(JSON.stringify({kind:'aglit-local-development-application-prepared-v1',sourceCommit:source,files:files.length,bytes:archivePin.bytes,guestReadiness:'unverified'}));
}
main().catch(()=>{console.error('Local development application preparation failed at '+phase+'; existing output preserved');process.exitCode=1});
