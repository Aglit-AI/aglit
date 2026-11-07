'use strict';
// Full immutable Windows VM baseline. The host controller is packaged separately.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
if(process.platform!=='win32'||process.arch!=='x64'||process.env.NODE_ENV!=='production'||process.env.CSC_IDENTITY_AUTO_DISCOVERY!=='false'||process.env.SKIP_CODE_SIGNING!=='1'||
 process.env.AGLIT_GITHUB_RELEASE!=='1'||process.env.AGLIT_GITHUB_RELEASE_PACKAGE!=='desktop-app'||process.env.AGLIT_GITHUB_WINDOWS_SIGNING_POLICY!=='unsigned-user-accepted'||process.env.AGLIT_FORCE_WIN_SIGN!=='0'||
 (process.env.AGLIT_BUNDLE_RUNTIME_TOOLS||'').trim()==='0'||['AGLIT_MANAGED_PLAIN_FILES','AGLIT_DESKTOP_DIST_SOURCE','AGLIT_FAST_PACK'].some(name=>(process.env[name]||'').trim()))throw Error('Explicit unsigned full Windows guest baseline required');
const repo=path.resolve(__dirname,'../..'),custody=require('../../scripts/deploy/customer-controller-windows-custody.cjs');
const source=process.env.AGLIT_DEPLOY_SOURCE_COMMIT;
if(typeof source!=='string'||!/^[a-f0-9]{40}$/.test(source))throw Error('Frozen Windows guest source required');
const env={...process.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'NUL',GIT_CONFIG_SYSTEM:'NUL',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'};
const git=args=>execFileSync('git',['-C',repo,...args],{env,stdio:['ignore','pipe','pipe'],timeout:15000,maxBuffer:1048576});
const read=(file,max)=>custody.heldBytes(file,max),hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const verifyInputs=()=>{custody.admitCanonicalWindowsQueues(repo);if(git(['rev-parse','HEAD']).toString().trim()!==source||git(['status','--porcelain','--untracked-files=no']).toString().trim())throw Error('Frozen Windows guest source changed');};
verifyInputs();
const config=require('./electron-builder.config.cjs');
const output=config.directories?.output;
if(typeof output!=='string'||!path.isAbsolute(output)||!/^release\/customer-native-guest-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(path.relative(repo,output).split(path.sep).join('/'))||fs.existsSync(output))throw Error('New isolated native Windows guest output required');
const verifyTarget=context=>{if(context.electronPlatformName!=='win32'||context.arch!==1)throw Error('Native Windows x64 guest target required');};
module.exports={...config,forceCodeSigning:false,
 extraResources:config.extraResources,
 beforePack:async context=>{verifyTarget(context);verifyInputs();await before(context);verifyInputs();},
 afterPack:async context=>{verifyTarget(context);verifyInputs();await after(context);verifyInputs();}
};
