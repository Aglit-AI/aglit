'use strict';
// Windows-only customer wrapper. Shared production runtime/identity and packaging
// hooks are retained. Unsigned Aglit is explicitly authorized; Oracle is verified
// separately at runtime. This does not publish, install, enable WHP, or reboot.
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {createPublicKey}=require('node:crypto');
const {validate}=require('../../scripts/deploy/package-customer-mac.cjs');
const schema=require('../../scripts/deploy/customer-host-entry.schema.json');
if(process.platform!=='win32'||process.arch!=='x64'||process.env.NODE_ENV!=='production') throw new Error('Native Windows x64 production builder required');
if(process.env.CSC_IDENTITY_AUTO_DISCOVERY!=='false') throw new Error('Explicit unsigned Windows package configuration required');
if(['CSC_LINK','WIN_CSC_LINK','WIN_CERT_SUBJECT','WIN_CERT_SHA1','WIN_CERTIFICATE_SUBJECT','WIN_CERTIFICATE_SHA1','AGLIT_WIN_CERT_SUBJECT','AGLIT_WIN_CERT_SHA1'].some(key=>Boolean(process.env[key]))) throw new Error('Unsigned customer build must not inherit signing credentials');
if(process.env.AGLIT_MANAGED_PLAIN_FILES || process.env.AGLIT_DESKTOP_DIST_SOURCE || ['AGLIT_BUNDLE_RUNTIME_TOOLS','AGLIT_BUNDLE_RUNTIME_PYTHON'].some(key=>process.env[key]==='0')) throw new Error('Complete shared ASAR runtime required');
const root=path.resolve(__dirname,'../..');
const git=args=>execFileSync('git',['-C',root,...args],{encoding:'utf8',timeout:15000}).trim();
const entryPath=process.env.AGLIT_CUSTOMER_ENTRY_MANIFEST;
const output=process.env.AGLIT_CUSTOMER_OUTPUT_DIR;
const exclusionsPath=process.env.AGLIT_CUSTOMER_FLEET_PUBLIC_KEYS;
for(const file of [entryPath,exclusionsPath]) if(!file||!path.isAbsolute(file)||fs.lstatSync(file).isSymbolicLink()||!fs.statSync(file).isFile()) throw new Error('Reviewed customer manifests required');
const entry=validate(schema,JSON.parse(fs.readFileSync(entryPath,'utf8')));
if(git(['rev-parse','HEAD'])!==entry.sourceCommit||git(['status','--porcelain','--untracked-files=no'])||entry.version!==require('./package.json').version) throw new Error('Clean reviewed frozen release source required');
// Do not produce a customer artifact while Windows is merely an unmounted leaf.
const main=fs.readFileSync(path.join(__dirname,'electron/customer-setup-main.ts'),'utf8');
const windowsMain=fs.readFileSync(path.join(__dirname,'electron/customer-windows-setup-main.ts'),'utf8');
if(!/mountCustomerWindowsFirstPartySetup/.test(main)||!/customer-windows-setup-main/.test(main)||!/createCustomerWindowsSetup/.test(windowsMain)||!/customer-windows-setup/.test(windowsMain)) throw new Error('Windows native setup dispatcher and factory must be mounted and reviewed before packaging');
const exclusions=JSON.parse(fs.readFileSync(exclusionsPath,'utf8'));
if(fs.statSync(exclusionsPath).size>256*1024||!exclusions||Object.keys(exclusions).sort().join(',')!=='kind,publicKeys'||exclusions.kind!=='aglit-fleet-public-key-exclusions-v1'||!Array.isArray(exclusions.publicKeys)||exclusions.publicKeys.length<1||exclusions.publicKeys.length>100||new Set(exclusions.publicKeys).size!==exclusions.publicKeys.length) throw new Error('Reviewed fleet public-key exclusions required');
for(const key of exclusions.publicKeys) if(typeof key!=='string'||key.length>16384||!key.startsWith('-----BEGIN PUBLIC KEY-----')||createPublicKey(key).asymmetricKeyType!=='rsa') throw new Error('Public RSA inventory only');
if(!output||!path.isAbsolute(output)||!path.relative(root,output).startsWith('release'+path.sep+'customer-')||fs.existsSync(output)) throw new Error('New isolated release/customer-* output required');
const base=require('./electron-builder.config.cjs');
if(base.appId!=='ai.aglit.desktop'||base.productName!=='Aglit Mini Computer'||base.executableName!=='Aglit AI'||base.asar===false||!base.beforePack||!base.afterPack) throw new Error('Shared production package identity and hooks required');
if((base.extraResources||[]).some(resource=>resource?.to==='customer-host-entry.json')) throw new Error('Duplicate customer entry');
module.exports={...base,forceCodeSigning:false,asar:true,directories:{...base.directories,output},
 win:{...base.win,signAndEditExecutable:false,signtoolOptions:undefined,target:[{target:'nsis',arch:['x64']},{target:'zip',arch:['x64']}],artifactName:'Aglit.Customer-${version}-windows-x64.${ext}'},
 nsis:{...base.nsis,oneClick:true,perMachine:false,allowElevation:false,allowToChangeInstallationDirectory:false,runAfterFinish:true},
 beforePack:async context=>{const hook=typeof base.beforePack==='function'?base.beforePack:require(path.resolve(__dirname,base.beforePack));await hook(context);if(git(['rev-parse','HEAD'])!==entry.sourceCommit||git(['status','--porcelain','--untracked-files=no'])) throw new Error('Packaging changed frozen source');},
 afterAllArtifactBuild:async result=>{
  const extra=typeof base.afterAllArtifactBuild==='function'?await base.afterAllArtifactBuild(result):[];
  const {writeCustomerWindowsInstallerManifest}=require('../../scripts/deploy/write-customer-windows-manifest.cjs');
  const manifest=await writeCustomerWindowsInstallerManifest({output,sourceCommit:entry.sourceCommit,version:entry.version});
  return[...(extra||[]),manifest];
 },
 extraResources:[...(base.extraResources||[]),{from:entryPath,to:'customer-host-entry.json'},{from:exclusionsPath,to:'customer-fleet-public-keys.json'},{from:path.join(__dirname,'electron/customer-windows-unattended.xml'),to:'customer-windows-unattended.xml'},{from:path.join(__dirname,'electron/customer-windows-postinstall.cmd'),to:'customer-windows-postinstall.cmd'}],
};
