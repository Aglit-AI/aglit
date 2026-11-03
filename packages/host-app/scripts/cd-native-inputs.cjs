'use strict';
// Full customer Host releases only. Input pins select bytes; ordinary native
// packaging still decides factory qualification, publisher and runtime admission.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const schema=require('./cd-native-inputs.schema.json');
const vendorSchema=require('./cd-native-inputs-v2.schema.json');
const macStoreSchema=require('./cd-native-inputs-mac-store.schema.json');
const digest=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const fail=()=>{throw Error('Mac Host qualified build inputs are unavailable or changed');};
const stamp=s=>[s.dev,s.ino,s.uid,s.gid,s.mode,s.nlink,s.size,s.mtimeNs,s.ctimeNs].join(':');
function applicable(target){return target.package==='packages/host-app'&&(target.platform==='darwin'||target.platform===undefined&&process.platform==='darwin');}
function setting(target){
 if(target.nativeBuildInput===undefined){if(applicable(target))throw Error('Mac Host requires its private nativeBuildInput selector');return;}
 if(!applicable(target)||target.platform!=='darwin'||!['build','build:mac-app-store'].includes(target.buildScript??'build')||typeof target.nativeBuildInput!=='string'||
  !path.isAbsolute(target.nativeBuildInput)||path.resolve(target.nativeBuildInput)!==target.nativeBuildInput||/[\x00-\x1f\x7f]/.test(target.nativeBuildInput))throw Error('nativeBuildInput is only supported for the native Mac Host or Mac App Store build');
}
function bytes(file,maximum=262144,minimum=1,privateFile=false){
 if(typeof file!=='string'||!path.isAbsolute(file)||path.resolve(file)!==file||/[\x00-\x1f\x7f]/.test(file))fail();
 for(let parent=path.dirname(file);;parent=path.dirname(parent)){
  const s=fs.lstatSync(parent);if(!s.isDirectory()||s.isSymbolicLink()||![0,process.getuid()].includes(s.uid)||(s.mode&0o022)||fs.realpathSync(parent)!==parent)fail();
  if(parent===path.dirname(parent))break;
 }
 const s=fs.lstatSync(file,{bigint:true});
 if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1n||s.uid!==BigInt(process.getuid())||(s.mode&(privateFile?0o077n:0o022n))||s.size<BigInt(minimum)||s.size>BigInt(maximum)||fs.realpathSync(file)!==file)fail();
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{
  const data=Buffer.alloc(maximum+1);let at=0;
  while(at<data.length){const count=fs.readSync(fd,data,at,data.length-at,at);if(!count)break;at+=count;}
  if(at!==Number(s.size)||at>maximum||stamp(s)!==stamp(fs.fstatSync(fd,{bigint:true}))||stamp(s)!==stamp(fs.lstatSync(file,{bigint:true})))fail();return data.subarray(0,at);
 }finally{fs.closeSync(fd);}
}
function closed(value,names){if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!names.includes(k)))fail();}
function parse(raw){
 const value=JSON.parse(raw),selected=value?.kind===macStoreSchema.properties.kind.const?macStoreSchema:value?.kind===vendorSchema.properties.kind.const?vendorSchema:schema;
 const required=selected.properties.inputs.required,allowed=Object.keys(selected.properties.inputs.properties);closed(value,Object.keys(selected.properties));
 if(selected.required.some(key=>!Object.hasOwn(value,key))||value.kind!==selected.properties.kind.const||[vendorSchema,macStoreSchema].includes(selected)&&value.setupSource!==selected.properties.setupSource.const||typeof value.notaryProfile!=='string'||!new RegExp(selected.properties.notaryProfile.pattern).test(value.notaryProfile))fail();
 closed(value.inputs,allowed);if(required.some(name=>!Object.hasOwn(value.inputs,name)))fail();
 for(const pin of [...Object.values(value.inputs),...(Object.hasOwn(value,'macAppStore')?[value.macAppStore]:[])]){closed(pin,['path','sha256']);if(Object.keys(pin).length!==2||typeof pin.path!=='string'||pin.path.length>4096||!path.isAbsolute(pin.path)||path.resolve(pin.path)!==pin.path||/[\x00-\x1f\x7f]/.test(pin.path)||typeof pin.sha256!=='string'||!/^[a-f0-9]{64}$/.test(pin.sha256))fail();}
 return value;
}
async function admit(target,borrowedScope){
 setting(target);if(!applicable(target))return null;
 if(process.platform!=='darwin'||process.arch!=='arm64')fail();
 const scope=borrowedScope??await require('../../../scripts/deploy/package-output-use.cjs').beginOwnedPaths([target.nativeBuildInput,path.dirname(target.nativeBuildInput)],'host-cd-native-input');
 let complete=false;
 try{
 if((fs.lstatSync(target.nativeBuildInput).mode&0o777)!==0o600)fail();
 const raw=bytes(target.nativeBuildInput,65536,1,true),value=parse(raw),identity=digest(raw);
 if(value.macAppStore){await scope.add([value.macAppStore.path,path.dirname(value.macAppStore.path)]);if(digest(bytes(value.macAppStore.path,65536,1,true))!==value.macAppStore.sha256)fail();}
 await scope.add(Object.values(value.inputs).flatMap(pin=>[pin.path,path.dirname(pin.path)]));
 // Reuse the producer's actual descriptor AND sibling resource hashes. No
 // producer job, device ID or metadata claim is used as release authority.
 await require('../../../scripts/deploy/pipeline-host-producer.cjs').admitInputs({inputs:value.inputs},{scope});
 const baselineFile=value.inputs.AGLIT_CUSTOMER_GUEST_BASELINE_MANIFEST.path;
 const baseline=JSON.parse(bytes(baselineFile,16384));
 require('../../../scripts/deploy/package-customer-mac.cjs').validate(require('../../../scripts/deploy/customer-guest-archive.schema.json'),baseline);
 const fleet=JSON.parse(bytes(value.inputs.AGLIT_CUSTOMER_FLEET_PUBLIC_KEYS.path));
 if(!fleet||Object.keys(fleet).sort().join(',')!=='kind,publicKeys'||fleet.kind!=='aglit-fleet-public-key-exclusions-v1'||!Array.isArray(fleet.publicKeys)||fleet.publicKeys.length<1||fleet.publicKeys.length>100||new Set(fleet.publicKeys).size!==fleet.publicKeys.length)fail();
 for(const key of fleet.publicKeys)if(typeof key!=='string'||key.length>16384||!key.startsWith('-----BEGIN PUBLIC KEY-----')||crypto.createPublicKey(key).asymmetricKeyType!=='rsa')fail();
 const archive=value.inputs.AGLIT_CUSTOMER_MAC_GUEST_ARCHIVE;
 if(archive&&(baseline.bytes>2*1024**3||archive.sha256!==baseline.sha256||fs.lstatSync(archive.path).size!==baseline.bytes))fail();
 if(!bytes(target.nativeBuildInput,65536,1,true).equals(raw))fail();
 complete=true;
 return{identity,macAppStore:value.macAppStore,environment:Object.fromEntries([...Object.entries(value.inputs).map(([key,pin])=>[key,pin.path]),...(value.setupSource?[['AGLIT_CUSTOMER_SETUP_SOURCE',value.setupSource]]:[]),['APPLE_NOTARY_PROFILE',value.notaryProfile],['CSC_NAME','Aglit AI, Inc. (8DVJD3J343)']]),async verify(){const current=await admit(target,scope);if(current.identity!==identity)fail();},close(){return scope.close();}};
 }finally{if(!complete&&!borrowedScope)await scope.close();}
}
function buildEnvironment(base,admission){
 const env={...base};for(const key of Object.keys(env))if(key.startsWith('AGLIT_CUSTOMER_')||['APPLE_NOTARY_PROFILE','CSC_NAME','CSC_LINK','CSC_KEY_PASSWORD','CSC_INSTALLER_LINK','CSC_INSTALLER_KEY_PASSWORD','WIN_CSC_LINK','WIN_CSC_KEY_PASSWORD','NODE_OPTIONS','NODE_PATH'].includes(key))delete env[key];
 return{...env,...admission.environment,AGLIT_LOW_RESOURCE_NICE:'19'};
}
async function dependencies({source,revision,stateDirectory,run,environment}){
 const planner=require('../../../scripts/deploy/pipeline-host-dependencies.cjs');
 const state=fs.lstatSync(stateDirectory);
 if(!state.isDirectory()||state.isSymbolicLink()||state.uid!==process.getuid()||(state.mode&0o022)||fs.realpathSync(stateDirectory)!==stateDirectory)fail();
 const nativePnpm=require('../../../scripts/deploy/bootstrap-host-mac-pnpm.cjs');
 const base=path.join(stateDirectory,'host-mac-tools'),tools=nativePnpm.toolsDirectory(stateDirectory);
 for(const directory of [base,tools]){
  fs.mkdirSync(directory,{recursive:true,mode:0o700});const st=fs.lstatSync(directory);
  if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid()||(st.mode&0o077)||fs.realpathSync(directory)!==directory)fail();
 }
 // Reuse the original native store lock. Keep it until the package's owned
 // build closes, so a successor cannot mutate tools still used by that build.
 const store=path.join(tools,'shared','package-store');
 const close=await require('../../../scripts/deploy/pipeline-package-store.cjs').acquireStore({store,jobId:'host-mac:'+revision,wait:false});
 let complete=false;
 try{
 const env={...environment};
 for(const key of Object.keys(env))if(/^(?:npm_config_|PNPM_|XDG_|electron_)/i.test(key))delete env[key];
 for(const name of ['config','cache','data','state','electron-cache','builder-cache','npm-cache']){
  const file=path.join(tools,name);fs.mkdirSync(file,{recursive:true,mode:0o700});const s=fs.lstatSync(file);
  if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o077)||fs.realpathSync(file)!==file)fail();
 }
 for(const name of ['user.npmrc','global.npmrc']){const file=path.join(tools,name);try{fs.writeFileSync(file,'',{flag:'wx',mode:0o600});}catch(error){if(error.code!=='EEXIST')throw error;}if(bytes(file,1,0).length!==0)fail();}
 Object.assign(env,{XDG_CONFIG_HOME:path.join(tools,'config'),XDG_CACHE_HOME:path.join(tools,'cache'),XDG_DATA_HOME:path.join(tools,'data'),XDG_STATE_HOME:path.join(tools,'state'),NPM_CONFIG_USERCONFIG:path.join(tools,'user.npmrc'),NPM_CONFIG_GLOBALCONFIG:path.join(tools,'global.npmrc'),NPM_CONFIG_CACHE:path.join(tools,'npm-cache'),npm_config_manage_package_manager_versions:'false',CI:'1',AGLIT_LOW_RESOURCE_NICE:'19'});
 let pm;
 const queued=(directory,args,childEnv)=>{if(pm)nativePnpm.select(tools);return run(process.execPath,[path.join(source,'scripts/deploy/with-heavy-deploy-lease.js'),'--label','package-cd-host-mac','--',process.execPath,path.join(source,'scripts/dev/low-resource-run.js'),'--',...args],{cwd:directory,env:childEnv,stdio:'inherit',shell:false});};
 await queued(tools,[process.execPath,path.join(source,'scripts/deploy/bootstrap-host-mac-pnpm.cjs'),'--source',source,'--revision',revision,'--tools',tools],nativePnpm.resourceEnvironment(env));
 pm=nativePnpm.select(tools);env.PATH=path.dirname(pm.executable)+path.delimiter+(env.PATH||'');
 const version=execFileSync(pm.executable,[...pm.args,'--version'],{cwd:tools,env,encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:20000}).trim();
 if(JSON.parse(fs.readFileSync(path.join(source,'package.json'))).packageManager!=='pnpm@'+version)fail();
 // Selected controllers contain source only. Provision the sole parser into
 // protected state before deriving the frozen Host graph; never borrow modules.
 const dependencyRoot=await require('./cd-native-yaml.cjs').provision({source,revision,tools,store,environment:env,queued,packageManager:pm});
 const plan=planner.planHostDependencies(source,revision,dependencyRoot);plan.prepare();
 await queued(plan.directory,[pm.executable,...pm.args,'install','--prod=false','--frozen-lockfile','--ignore-scripts','--node-linker=isolated','--package-import-method=clone','--os','darwin','--cpu','arm64','--store-dir',store,'--reporter','append-only'],env);
 plan.verify();plan.link();plan.verifyLink();
 const electron=fs.realpathSync(path.join(plan.directory,'node_modules/electron'));
 if(!electron.startsWith(source+path.sep+'node_modules'+path.sep))fail();
 // The sole explicit runtime resource step uses the pinned package's shipped
 // checksums. It does not run package lifecycle hooks or launch Electron.
 await queued(source,[process.execPath,path.join(electron,'install.js')],{...env,electron_config_cache:path.join(tools,'electron-cache'),ELECTRON_INSTALL_PLATFORM:'darwin',ELECTRON_INSTALL_ARCH:'arm64'});
 plan.verify();plan.verifyLink();
 complete=true;
 return{environment:{...env,electron_config_cache:path.join(tools,'electron-cache'),ELECTRON_BUILDER_CACHE:path.join(tools,'builder-cache')},verify(){nativePnpm.select(tools);},close};
 }finally{if(!complete)close();}
}
module.exports={applicable,setting,parse,admit,buildEnvironment,dependencies};
