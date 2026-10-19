'use strict';
// Full immutable Windows VM baseline. The host controller is packaged separately.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
if(process.platform!=='win32'||process.arch!=='x64'||process.env.NODE_ENV!=='production'||process.env.CSC_IDENTITY_AUTO_DISCOVERY!=='false'||process.env.SKIP_CODE_SIGNING!=='1'||
 process.env.AGLIT_GITHUB_RELEASE!=='1'||process.env.AGLIT_GITHUB_RELEASE_PACKAGE!=='desktop-app'||process.env.AGLIT_GITHUB_WINDOWS_SIGNING_POLICY!=='unsigned-user-accepted'||process.env.AGLIT_FORCE_WIN_SIGN!=='0'||
 (process.env.AGLIT_BUNDLE_RUNTIME_TOOLS||'').trim()==='0'||['AGLIT_MANAGED_PLAIN_FILES','AGLIT_DESKTOP_DIST_SOURCE','AGLIT_FAST_PACK'].some(name=>(process.env[name]||'').trim()))throw Error('Explicit unsigned full Windows guest baseline required');
const repo=path.resolve(__dirname,'../..'),custody=require('../../scripts/deploy/customer-controller-windows-custody.cjs');
const {derivePublicFleetExclusions}=require('../../scripts/deploy/customer-guest-public-fleet.cjs');
const source=process.env.AGLIT_DEPLOY_SOURCE_COMMIT;
if(typeof source!=='string'||!/^[a-f0-9]{40}$/.test(source))throw Error('Frozen Windows guest source required');
const env={...process.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'NUL',GIT_CONFIG_SYSTEM:'NUL',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'};
const git=args=>execFileSync('git',['-C',repo,...args],{env,stdio:['ignore','pipe','pipe'],timeout:15000,maxBuffer:1048576});
const read=(file,max)=>custody.heldBytes(file,max),hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const pathInput=process.env.AGLIT_CUSTOMER_FLEET_PUBLIC_KEYS,pin=process.env.AGLIT_CUSTOMER_FLEET_PUBLIC_KEYS_SHA256;
if(typeof pathInput!=='string'||!path.isAbsolute(pathInput)||path.resolve(pathInput).toLowerCase()!==pathInput.toLowerCase()||typeof pin!=='string'||!/^[a-f0-9]{64}$/.test(pin))throw Error('Pinned public-only fleet inventory required');
const registryPath=path.relative(repo,path.join(require('../../scripts/deploy/pipeline-package-root.cjs').pipelinePackageRoot(repo),'data/managed-device-registry.json')).split(path.sep).join('/');
const registry=read(path.join(repo,registryPath),1048576),publicBytes=read(pathInput,262144);
if(hash(publicBytes)!==pin)throw Error('Actual public exclusion bytes differ');
const expected=derivePublicFleetExclusions(registry);
if(!Buffer.isBuffer(expected)||!publicBytes.equals(expected))throw Error('Source-bound public exclusions differ');
const verifyInputs=()=>{custody.admitCanonicalWindowsQueues(repo);
 if(git(['rev-parse','HEAD']).toString().trim()!==source||git(['status','--porcelain','--untracked-files=no']).toString().trim()||!git(['show',source+':'+registryPath]).equals(registry)||!read(path.join(repo,registryPath),1048576).equals(registry)||!read(pathInput,262144).equals(publicBytes))throw Error('Frozen Windows guest source/public inventory changed');};
verifyInputs();
const config=require('./electron-builder.config.cjs');
const output=config.directories?.output;
if(typeof output!=='string'||!path.isAbsolute(output)||!/^release\/customer-native-guest-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(path.relative(repo,output).split(path.sep).join('/'))||fs.existsSync(output))throw Error('New isolated native Windows guest output required');
if((config.extraResources||[]).some(row=>['customer-fleet-public-keys.json','customer-host-entry.json','customer-windows-guest-baseline.json'].includes(row?.to)))throw Error('Guest resource mapping must be unique and separate from host setup');
// The existing v2 consumer admits nonempty files only. This mapping contains
// only the tracked zero-byte Git placeholder, not runtime/user workspace data.
const placeholders=(config.extraResources||[]).filter(row=>row?.to==='workspaces');
if(placeholders.length!==1||Object.keys(placeholders[0]).sort().join(',')!=='filter,from,to'||placeholders[0].from!=='resources/workspaces'||JSON.stringify(placeholders[0].filter)!=='[".keep"]'||git(['show',source+':packages/desktop-app/resources/workspaces/.keep']).length!==0)throw Error('Exact empty workspace placeholder mapping required');
const before=require('./scripts/before-pack.js'),after=require('./scripts/after-pack.js');
const copied=context=>path.join(context.appOutDir,'resources','customer-fleet-public-keys.json');
const verifyCopied=context=>{if(!read(copied(context),262144).equals(publicBytes))throw Error('Packaged guest public exclusions differ');};
const verifyTarget=context=>{if(context.electronPlatformName!=='win32'||context.arch!==1)throw Error('Native Windows x64 guest target required');};
module.exports={...config,forceCodeSigning:false,
 extraResources:[...(config.extraResources||[]).filter(row=>row!==placeholders[0]),{from:pathInput,to:'customer-fleet-public-keys.json'}],
 beforePack:async context=>{verifyTarget(context);verifyInputs();await before(context);verifyInputs();},
 afterPack:async context=>{verifyTarget(context);verifyInputs();await after(context);verifyCopied(context);verifyInputs();}
};
