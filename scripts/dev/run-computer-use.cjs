#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { parseArgs } = require('node:util');
const sourceRoot = path.resolve(__dirname, '../..');
const {values} = parseArgs({options:{root:{type:'string'},entry:{type:'string'},executable:{type:'string'},port:{type:'string'},helper:{type:'string'},'prepare-only':{type:'boolean'}}});
if (!values.root || !values.entry || !values.executable) throw Error('Use --root ABSOLUTE_ISOLATED_ROOT --entry ABSOLUTE_SOURCE_MAIN --executable ABSOLUTE_ELECTRON [--port 57317] [--prepare-only]');
if (['AGLIT_MANAGED_DEVICE','AGLIT_LOCAL_GUEST','AGLIT_MANAGED_RUNTIME'].some(key=>process.env[key]==='1')) throw Error('Source Computer Use requires an original development host');
for (const name of ['root','entry','executable']) if (!path.isAbsolute(values[name])) throw Error('Absolute source paths required');
const port = Number(values.port || 57317);
if (!Number.isSafeInteger(port) || port<1024 || port>65531) throw Error('Invalid base port');
const root=values.root,profile=path.join(root,'profile'),entry=fs.realpathSync(values.entry),executable=fs.realpathSync(values.executable);
if(path.basename(root)!=='Aglit Computer Use')throw Error('Use an isolated directory ending in Aglit Computer Use');
const base = process.platform==='darwin'?path.join(os.homedir(),'Library/Application Support'):process.platform==='win32'?process.env.APPDATA||path.join(os.homedir(),'AppData/Roaming'):path.join(os.homedir(),'.config');
const {assertIsolatedDevUserDataPath}=require('../../packages/desktop-app/shared/user-data-isolation');
for(const name of ['Aglit Computer Use','Aglit AI'])assertIsolatedDevUserDataPath(root,path.join(base,name));
if(fs.realpathSync(path.dirname(root))!==path.dirname(root) || fs.existsSync(root)&&fs.realpathSync(root)!==root)throw Error('Canonical source parent required');
fs.mkdirSync(profile,{recursive:true,mode:0o700});fs.chmodSync(root,0o700);
const receipt={kind:'aglit-computer-use-development-v1',root,profile,sourceRoot,executable,ports:Array.from({length:5},(_,i)=>port+i),sha256:crypto.createHash('sha256').update(fs.readFileSync(executable)).digest('hex')};
const file=path.join(root,'installation.json');
if(fs.existsSync(file)){const previous=JSON.parse(fs.readFileSync(file,'utf8'));if(JSON.stringify(previous)!==JSON.stringify(receipt))throw Error('Existing development receipt differs; preserve it and choose another source root');}
else fs.writeFileSync(file,JSON.stringify(receipt),{flag:'wx',mode:0o600});
const env={...process.env,NODE_PATH:[path.join(sourceRoot,'node_modules'),process.env.NODE_PATH].filter(Boolean).join(path.delimiter),NODE_ENV:'development',AGLIT_DEV_SOURCE_ROOT:sourceRoot,AGLIT_DEV_COMPUTER_USE_ROOT:root,AGLIT_DEV_USER_DATA_PATH:profile,AGLIT_DEV_ELECTRON_USER_DATA_PATH:profile,AGLIT_DEV_USE_PACKAGED_USER_DATA:'0'};
// Trust the same private Dev Worker as the web launcher. Import only its public
// identity; the Worker's private signing key never enters the Desktop process.
const publicApi=(env.AGLIT_PUBLIC_API_URL||env.PUBLIC_API_URL||'').replace(/\/$/,'');
if(['https://console.aglit.app','https://console.aglit.app/api','http://127.0.0.1:58887','http://127.0.0.1:58887/api'].includes(publicApi)){
  const vars=path.join(os.homedir(),'.aglit-ai/development/private-dev-api/.dev.vars');
  const supplied=env.AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY?.trim();
  const entries=supplied?[]:[...fs.readFileSync(vars,'utf8').matchAll(/^AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY\s*=\s*(.+)$/gm)];
  if(!supplied&&entries.length!==1)throw Error('Existing private Dev Worker public identity required');
  const key=supplied||JSON.parse(entries[0][1]);
  if(typeof key!=='string'||!key||crypto.createPublicKey({key:Buffer.from(key,'base64'),format:'der',type:'spki'}).asymmetricKeyType!=='rsa')
    throw Error('Private Dev Worker identity must be an RSA public SPKI key');
  env.AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY=key;
  env.AGLIT_REMOTE_DOMAIN??='aglit.app';
  env.AGLIT_REMOTE_APP_HOST??='console.aglit.app';
}
require('../../packages/desktop-app/shared/computer-use-development.cjs').readComputerUseDevelopment(env);
const dist = path.resolve(path.dirname(entry), '../..');
if (path.join(dist,'desktop-app','electron','main.js') !== entry) throw Error('Use the canonical compiled Electron main entry');
// Use the same provider dependency closure and runtime resolver as launch-electron.
process.env.AGLIT_ELECTRON_DIST_DIR = dist;
const runtimeBase = process.env.AGLIT_DEV_RUNTIME_ROOT_BASE || path.join(root,'runtime-emulation');
const runtime = require('../../packages/desktop-app/scripts/prepare-dev-runtime-emulation').prepareDevRuntimeEmulationRoot({baseDir:runtimeBase});
env.AGLIT_ELECTRON_DIST_DIR = dist;
env.AGLIT_DEV_RUNTIME_ROOT_BASE = runtimeBase;
env.AGLIT_RUNTIME_ROOT = runtime.runtimeRoot;
env.AGLIT_AI_PATH = runtime.resourcesRoot;

if(values.helper){
 require('../../packages/desktop-app/scripts/utils/codex-computer-use-bundle.cjs').inspect(values.helper);
 env.AGLIT_DEV_CODEX_COMPUTER_USE_BUNDLE=values.helper;
 // Reuse the input helper paired with this installed native generation.
 // Preparing the JS runtime alone does not provision native input binaries.
 const inputHelper=path.join(path.dirname(path.dirname(values.helper)),'app.asar.unpacked','dist-electron','desktop-app','bin','screen-capture-helper.app','Contents','MacOS','screen-capture-helper');
 if(!env.AGLIT_SCK_HELPER_PATH&&fs.existsSync(inputHelper))env.AGLIT_SCK_HELPER_PATH=inputHelper;
}
const app=path.join(root,'source-app');fs.mkdirSync(app,{recursive:true,mode:0o700});if(fs.realpathSync(app)!==app)throw Error('Canonical source app required');fs.writeFileSync(path.join(app,'package.json'),JSON.stringify({name:'aglit-computer-use-source',version:'5.0.0-local.1',main:entry}),{mode:0o600});
process.stdout.write(JSON.stringify({root,profile,ports:receipt.ports,entry,runtimeRoot:runtime.runtimeRoot,resourcesRoot:runtime.resourcesRoot,cliEnvironment:{NODE_ENV:'development',AGLIT_DEV_SOURCE_ROOT:sourceRoot,AGLIT_DEV_COMPUTER_USE_ROOT:root}},null,2)+'\n');
if(!values['prepare-only']){
 const child=spawn(executable,[app,'--computer-use'],{cwd:sourceRoot,env,stdio:'inherit'});
 for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>child.kill(signal));
 child.on('error',error=>{process.stderr.write(error.message+'\n');process.exitCode=1});
 child.on('exit',code=>{process.exitCode=code??1});
}
