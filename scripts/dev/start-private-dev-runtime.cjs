#!/usr/bin/env node
'use strict';
// Launch Services preserves the app's macOS privacy identity. A raw launchd
// binary spawn can attribute capture to the launcher instead of the app.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawn,spawnSync,execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..');
const pipeline=path.join(os.homedir(),'.aglit-ai/pipelines/mobile-dev-cache-20261101');
const environment=JSON.parse(fs.readFileSync(path.join(pipeline,'security-replay-env.json'),'utf8'));
environment.AGLIT_SKIP_LOCAL_WINDOW='1';
// Launch Services does not inherit the interactive shell toolchain.
// Preserve its session PATH while making this launcher's real Node available.
environment.PATH=[path.dirname(fs.realpathSync(process.execPath)),path.join(root,'node_modules','.bin'),environment.PATH||process.env.PATH||'/usr/bin:/bin:/usr/sbin:/sbin'].join(path.delimiter);
const profileRoot=path.join(os.homedir(),'.aglit-ai/pipeline/pdev/Aglit Computer Use');
const app=path.join(root,'node_modules/electron/dist/Electron.app');
const sourceApp=path.join(profileRoot,'source-app');
const entry=JSON.parse(fs.readFileSync(path.join(sourceApp,'package.json'),'utf8')).main;
if(typeof entry!=='string'||!path.isAbsolute(entry))throw Error('Select a validated source generation with run-computer-use --prepare-only first');
// Each compiled generation gets its own existing runtime cache. Preparing the
// next generation must not replace files used by the currently running API.
environment.AGLIT_DEV_RUNTIME_ROOT_BASE=path.join(path.resolve(path.dirname(entry),'../../..'),'runtime-emulation');
const prepared=spawnSync(process.execPath,[path.join(root,'scripts/dev/run-computer-use.cjs'),'--root',profileRoot,'--entry',entry,'--executable',path.join(app,'Contents/MacOS/Electron'),'--port','58817','--prepare-only'],{cwd:root,env:{...process.env,...environment},encoding:'utf8'});
if(prepared.status!==0){console.error('Original Dev runtime preparation failed');process.exit(1);}
const receipt=JSON.parse(prepared.stdout);if(receipt.profile!==path.join(profileRoot,'profile'))throw Error('Original Dev profile required');
environment.AGLIT_RUNTIME_ROOT=receipt.runtimeRoot;
environment.AGLIT_AI_PATH=receipt.resourcesRoot;
environment.AGLIT_ELECTRON_DIST_DIR=path.resolve(path.dirname(entry),'../..');
const args=['-n','-W','-g','-a',app];
for(const [key,value] of Object.entries(environment))args.push('--env',`${key}=${value}`);
args.push('--args',sourceApp,'--computer-use');
const child=spawn('/usr/bin/open',args,{cwd:root,env:process.env,stdio:'inherit'});
for(const signal of ['SIGTERM','SIGINT'])process.once(signal,()=>{
 const result=spawnSync('/usr/sbin/lsof',['-t','-iTCP:58817','-sTCP:LISTEN'],{encoding:'utf8'});
 for(const text of result.stdout.trim().split(/\s+/)){const pid=Number(text);if(!Number.isSafeInteger(pid)||pid<=1)continue;
  try{const command=execFileSync('/bin/ps',['-p',String(pid),'-o','command='],{encoding:'utf8'});
   if(command.includes(path.join(app,'Contents/MacOS/Electron'))&&command.includes(sourceApp))process.kill(pid,signal);
  }catch{}
 }
 child.kill(signal);
});
child.on('error',error=>{console.error(error.message);process.exitCode=1;});
child.on('exit',code=>process.exit(code??1));
