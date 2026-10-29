'use strict';
// One original mobile graph. pnpm owns any admitted hoisted-to-isolated
// transition; this module never deletes a graph or rewrites pnpm metadata.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const {createRequire}=require('node:module');
const {randomUUID}=require('node:crypto');
const {nativePackageManager}=require('./native-package-manager.cjs');
const receipt=require('./package-receipt-files.cjs');
const {need,hash}=receipt;
const PROTOCOL='aglit-mobile-declared-root-importers-v2';
const IMPORTERS=Object.freeze(['packages/crypto','packages/mobile-app','packages/public-api-client','packages/types']);
const NAMES=Object.freeze(['@aglit-ai/crypto','@aglit-ai/mobile-app','@aglit-ai/public-api-client','@aglit-ai/types']);
const DECLARED_IMPORTERS=Object.freeze(['.',...IMPORTERS]);
// Native pnpm 12.6 always installs the workspace root. This release protocol
// explicitly admits its existing 95/7/11 dependency pins; it is not a minimal graph.
const ROOT_DEPENDENCIES_SHA256='07841f34871c16738e15879a1fbeef9441e952f21eaa9f0ed021ee4270cf0817';
const DEPENDENCY_SECTIONS=Object.freeze(['dependencies','devDependencies','optionalDependencies']);
const dependencyDeclaration=m=>Object.fromEntries(DEPENDENCY_SECTIONS.map(section=>[section,Object.fromEntries(Object.entries(m[section]||{}).sort(([a],[b])=>a<b?-1:a>b?1:0))]));

const fingerprint=s=>['dev','ino','mode','uid','gid','nlink','size','birthtimeNs','mtimeNs','ctimeNs'].map(k=>String(s[k]));
function held(file,maximum=32*1024**2){
 receipt.canonical(file);const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const s=fs.fstatSync(fd,{bigint:true});need(s.isFile()&&s.uid===BigInt(process.getuid())&&s.nlink===1n&&!(s.mode&0o022n)&&s.size>0n&&s.size<=BigInt(maximum),'Original bounded dependency control required');const bytes=fs.readFileSync(fd);need(bytes.length===Number(s.size)&&JSON.stringify(fingerprint(s))===JSON.stringify(fingerprint(fs.fstatSync(fd,{bigint:true})))&&JSON.stringify(fingerprint(s))===JSON.stringify(fingerprint(fs.lstatSync(file,{bigint:true}))),'Dependency control changed');return {path:file,bytes,sha256:hash(bytes),native:fingerprint(s)};}finally{fs.closeSync(fd);}
}
function deferredDependency(id,lock){
 if(typeof id!=='string'||!id.length||id.length>4096||id.startsWith('.'))return false;
 // Match pnpm 12.6 current_contains_dep_path: an exact snapshot or the
 // still-locked package without its peer suffix. Peer variants can disappear
 // while their deliberately deferred lifecycle debt remains in pendingBuilds.
 const token=/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+@[0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9.-]+)?(?:\+[a-zA-Z0-9.-]+)?$/;
 const start=id.indexOf('('),base=start<0?id:id.slice(0,start);
 if(!token.test(base)||!Object.hasOwn(lock.snapshots,id)&&!Object.hasOwn(lock.packages,base))return false;
 if(start<0)return true;
 const stack=[];let begin=start;
 for(let i=start;i<id.length;i++){
  if(id[i]==='('){if(stack.length>=64||i===begin&&i!==start&&id[i-1]!==')'||i>begin&&!token.test(id.slice(begin,i)))return false;stack.push(i);begin=i+1;}
  else if(id[i]===')'){if(!stack.length||i===begin&&id[i-1]!==')'||i>begin&&!token.test(id.slice(begin,i))||i+1<id.length&&!['(',')'].includes(id[i+1]))return false;stack.pop();begin=i+1;}
  else if(!stack.length)return false;
 }
 return !stack.length&&begin===id.length;
}
function plan(root){
 need(fs.realpathSync(root)===root,'Original mobile source root required');
 const selected=new Set(NAMES),inputs=[];
 for(const [i,relative]of IMPORTERS.entries()){
  const row=held(path.join(root,relative,'package.json')),m=JSON.parse(row.bytes);inputs.push(row);
  need(m.name===NAMES[i],'Reviewed mobile importer identity required');
  if(relative==='packages/mobile-app')need(m.devDependencies?.['adm-zip']==='0.6.1','Declared mobile release scanner dependency required');
  for(const section of ['dependencies','devDependencies','optionalDependencies','peerDependencies'])for(const [name,pin]of Object.entries(m[section]||{})){
   if(/^(?:workspace|file|link|portal):/.test(pin))need(selected.has(name)&&pin==='workspace:*','New mobile local dependency requires an explicit importer review');
  }
  if(relative==='packages/types')need(m.devDependencies?.yaml==='2.9.1'&&m.devDependencies?.['openapi-typescript']==='^7.6.1','Types-owned schema generation tools required');
 }
 for(const relative of ['package.json','pnpm-lock.yaml','pnpm-workspace.yaml','.npmrc','packages/mobile-app/scripts/package-commands.cjs','scripts/deploy/package-build-dependencies.cjs','scripts/deploy/mobile-dependency-scope.cjs','scripts/deploy/mobile-dependency-transition.py','scripts/deploy/package-dependency-heavy-lease.py','scripts/deploy/package-output-native-custody.py','scripts/deploy/with-heavy-deploy-lease.js','scripts/sync/types-tooling.cjs'])inputs.push(held(path.join(root,relative)));
 const rootManifest=JSON.parse(inputs.find(r=>r.path===path.join(root,'package.json')).bytes);
 need(rootManifest.packageManager==='pnpm@12.6.0'&&rootManifest.name==='@aglit-ai/desktop-app'&&hash(Buffer.from(JSON.stringify(dependencyDeclaration(rootManifest))))===ROOT_DEPENDENCIES_SHA256,'Reviewed existing root dependency declaration required');
 for(const relative of ['packages/root-workspace','packages/sdk','packages/shared-ui'])inputs.push(held(path.join(root,relative,'package.json')));
 for(const relative of ['.pnpmfile.cjs','.pnpmfile.js','.pnpmfile.mjs',...IMPORTERS.map(p=>p+'/.npmrc')])need(!fs.existsSync(path.join(root,relative)),'New importer hooks/config require an explicit scope review');
 const args=['install',...IMPORTERS.flatMap(p=>['--workspace-packages',p]),'--filter','@aglit-ai/mobile-app...','--node-linker=isolated','--frozen-lockfile','--ignore-scripts',...(process.platform==='darwin'?['--package-import-method=clone']:[])];
 return {protocol:PROTOCOL,importers:DECLARED_IMPORTERS,linker:'isolated',args,inputs,inputsSha256:hash(Buffer.from(JSON.stringify({protocol:PROTOCOL,args,inputs:inputs.map(r=>[path.relative(root,r.path),r.sha256])})))};
}
function metadata(root){
 const modules=path.join(root,'node_modules');if(!fs.existsSync(modules))return null;
 receipt.directory(modules);const moduleDevice=fs.lstatSync(modules,{bigint:true}).dev,rows=['.modules.yaml','.pnpm/lock.yaml','.pnpm-workspace-state-v1.json'].map(p=>held(path.join(modules,p)));
 const yaml=require('../sync/types-tooling.cjs').load('yaml');
 need(require('../sync/types-tooling.cjs').load('yaml/package.json').version==='2.9.1','Original schema parser required');
 const parse=bytes=>{const docs=yaml.parseAllDocuments(bytes.toString('utf8'),{uniqueKeys:true});need(docs.length===1&&!docs[0].errors.length,'One complete original dependency manifest required');return docs[0].toJS({maxAliasCount:0});};
 const m=parse(rows[0].bytes),lock=parse(rows[1].bytes),state=JSON.parse(rows[2].bytes);
 const required=['allowBuilds','hoistPattern','hoistedDependencies','included','layoutVersion','nodeLinker','packageManager','pendingBuilds','prunedAt','publicHoistPattern','skipped','storeDir','virtualStoreDir','virtualStoreDirMaxLength'];
 need(required.every(k=>Object.hasOwn(m,k))&&Object.keys(m).every(k=>required.includes(k)||['hoistedLocations','injectedDeps','ignoredBuilds','registries'].includes(k))&&m.layoutVersion===5&&m.packageManager==='pnpm@12.6.0'&&['hoisted','isolated'].includes(m.nodeLinker)&&Array.isArray(m.pendingBuilds)&&(!m.ignoredBuilds||Array.isArray(m.ignoredBuilds)&&!m.ignoredBuilds.length)&&['dependencies','devDependencies','optionalDependencies'].every(k=>m.included?.[k]===true)&&typeof m.virtualStoreDir==='string'&&path.resolve(modules,m.virtualStoreDir)===path.join(modules,'.pnpm')&&m.storeDir&&path.isAbsolute(m.storeDir)&&fs.realpathSync(m.storeDir)===m.storeDir&&lock.lockfileVersion==='9.0','Unknown or interrupted original dependency graph stays protected');
 // pnpm 12.6 records dependency lifecycle debt even after a successful
 // --ignore-scripts install. Admit only installed-lock dependency subjects;
 // this neither executes that debt nor attests any native build as complete.
 need(lock.snapshots&&typeof lock.snapshots==='object'&&!Array.isArray(lock.snapshots)&&lock.packages&&typeof lock.packages==='object'&&!Array.isArray(lock.packages)&&m.pendingBuilds.length<=4096&&new Set(m.pendingBuilds).size===m.pendingBuilds.length&&m.pendingBuilds.every(id=>deferredDependency(id,lock)),'Unknown deferred dependency build stays protected');
 need(Object.keys(state).sort().join(',')==='filteredInstall,lastValidatedTimestamp,pnpmfiles,projects,settings'&&typeof state.filteredInstall==='boolean'&&Number.isSafeInteger(state.lastValidatedTimestamp)&&state.lastValidatedTimestamp>0&&Array.isArray(state.pnpmfiles)&&!state.pnpmfiles.length&&state.settings&&typeof state.settings==='object'&&!Array.isArray(state.settings)&&state.projects&&typeof state.projects==='object'&&!Array.isArray(state.projects),'Original dependency workspace state required');
 const manifests=[],workspaceLinks=new Map();
 need(Object.keys(state.projects).length>0&&Object.keys(state.projects).length<=128,'Bounded original workspace manifest inventory required');
 for(const project of Object.keys(state.projects).sort()){
  need(project===root||/^packages\/(?:[a-z0-9-]+|sdk\/typescript)$/.test(path.relative(root,project)),'Original workspace project escaped its source');
  const row=held(path.join(project,'package.json')),manifest=JSON.parse(row.bytes);manifests.push(row);
  if(project!==root){need(typeof manifest.name==='string'&&/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/.test(manifest.name)&&!workspaceLinks.has(manifest.name),'Unique original workspace package required');workspaceLinks.set(manifest.name,project);}
 }
 const membership=[];
 if(m.nodeLinker==='hoisted'){
  need(m.hoistedLocations&&typeof m.hoistedLocations==='object'&&!Array.isArray(m.hoistedLocations),'Complete original hoisted locations required');
  const allowed=new Set(),scopes=new Map();
  for(const locations of Object.values(m.hoistedLocations)){
   need(Array.isArray(locations)&&locations.length<=128,'Bounded original hoisted locations required');
   for(const location of locations){
    need(typeof location==='string'&&!path.isAbsolute(location)&&!location.split('/').some(p=>!p||p==='.'||p==='..'),'Original hoisted location escaped source');
    if(!location.startsWith('node_modules/'))continue;
    const parts=location.slice('node_modules/'.length).split('/');
    need(/^(?:@[a-z0-9._-]+|[a-z0-9._-]+)$/.test(parts[0]),'Original hoisted package name required');
    allowed.add(parts[0]);
    if(parts[0].startsWith('@')){need(parts.length>=2&&/^[a-z0-9._-]+$/.test(parts[1]),'Original scoped package name required');if(!scopes.has(parts[0]))scopes.set(parts[0],new Set());scopes.get(parts[0]).add(parts[1]);}
   }
  }
  const bind=(directory,expected,preserveHidden=false)=>{
   const entries=fs.readdirSync(directory).sort();need(entries.length<=8192,'Bounded original dependency entries required');
   const observed=[];
   for(const name of entries.filter(n=>!preserveHidden||!n.startsWith('.'))){
    const file=path.join(directory,name),s=fs.lstatSync(file,{bigint:true}),fullName=directory===modules?name:path.basename(directory)+'/'+name;
    const project=workspaceLinks.get(fullName),link=s.isSymbolicLink()?fs.readlinkSync(file):null;
    const originalWorkspaceLink=project&&s.isSymbolicLink()&&link===path.relative(directory,project)&&fs.realpathSync(file)===project;
    const emptyScope=directory===modules&&/^@[a-z0-9._-]+$/.test(name)&&s.isDirectory()&&!s.isSymbolicLink()&&s.dev===moduleDevice&&fs.readdirSync(file).length===0;
    need(expected.has(name)||originalWorkspaceLink||emptyScope,'Unknown top-level dependency entry stays protected');
    need((s.isDirectory()||s.isSymbolicLink())&&s.uid===BigInt(process.getuid())&&(s.isSymbolicLink()?s.nlink===1n&&fs.realpathSync(file).startsWith(root+path.sep):!(s.mode&0o022n)),'Original package entry ownership changed');
    observed.push({name,native:fingerprint(s),link});
    if(emptyScope)membership.push({path:file,names:[],entries:[]});
   }
   membership.push({path:directory,names:entries,entries:observed});
  };
  bind(modules,allowed,true);
  for(const [scope,expected]of scopes)if(fs.existsSync(path.join(modules,scope))){const dir=path.join(modules,scope);receipt.directory(dir);bind(dir,expected);}
 }
 return {rows,manifests,membership,lock,projects:Object.keys(state.projects),linker:m.nodeLinker,store:m.storeDir,sha256:hash(Buffer.from(JSON.stringify(rows.map(r=>[r.path,r.sha256])))),importers:Object.keys(lock.importers||{})};
}
function declaredGraph(root,selected,observed){
 need(observed?.linker==='isolated'&&JSON.stringify(observed.importers.slice().sort())===JSON.stringify(DECLARED_IMPORTERS.slice().sort())&&JSON.stringify(observed.projects.slice().sort())===JSON.stringify(DECLARED_IMPORTERS.map(p=>path.resolve(root,p)).sort()),'Only the declared root and four mobile importers are admitted');
 const yaml=require('../sync/types-tooling.cjs').load('yaml'),documents=yaml.parseAllDocuments(selected.inputs.find(r=>r.path===path.join(root,'pnpm-lock.yaml')).bytes.toString('utf8'),{uniqueKeys:true});
 need(documents.length>=1&&documents.length<=2&&documents.every(d=>!d.errors.length),'Original complete frozen lockfile required');
 const wanted=documents.at(-1).toJS({maxAliasCount:0});need(wanted.lockfileVersion==='9.0'&&wanted.importers,'Original frozen workspace importers required');
 for(const relative of DECLARED_IMPORTERS){
  const manifest=JSON.parse(selected.inputs.find(r=>r.path===path.join(root,relative,'package.json')).bytes),installed=observed.lock.importers[relative],frozen=wanted.importers[relative];
  need(installed&&frozen,'Original frozen importer unavailable');
  for(const section of DEPENDENCY_SECTIONS){
   const authored=manifest[section]||{},actual=installed[section]||{},locked=frozen[section]||{};
   need(JSON.stringify(Object.keys(actual).sort())===JSON.stringify(Object.keys(authored).sort())&&Object.entries(authored).every(([name,pin])=>actual[name]?.specifier===pin&&locked[name]?.specifier===pin),'Declared importer dependency specifiers differ from source/frozen lock');
   need(Object.entries(actual).every(([name,value])=>typeof value.version==='string'&&value.version===locked[name]?.version),'Declared resolved dependency version differs from frozen lock');
  }
 }
}
function packageHealth(root,observed){
 for(const [relative,names,bins]of [
  ['packages/mobile-app',['expo','react-native','@babel/core','esbuild','typescript','adm-zip'],['expo','react-native','esbuild','tsc']],
  ['packages/types',['yaml','openapi-typescript','typescript'],['openapi-typescript','tsc']],
 ]){
  const owner=createRequire(path.join(root,relative,'package.json'));
  for(const name of names){
   const file=fs.realpathSync(owner.resolve(name+'/package.json'));need(file.startsWith(root+path.sep),'Original importer tool escaped its source graph');
   const actual=JSON.parse(held(file).bytes),locked=DEPENDENCY_SECTIONS.map(k=>observed.lock.importers[relative][k]?.[name]).find(Boolean);
   need(locked&&typeof locked.version==='string'&&actual.name===name&&actual.version===locked.version.split('(')[0],'Declared importer tool version differs from installed frozen importer');
  }
  for(const name of bins){const file=fs.realpathSync(path.join(root,relative,'node_modules/.bin',name));need(file.startsWith(root+path.sep),'Original importer binary escaped its graph');held(file);fs.accessSync(file,fs.constants.X_OK);}
 }
}
function unchanged(rows){for(const row of rows){const fresh=held(row.path);need(fresh.sha256===row.sha256&&JSON.stringify(fresh.native)===JSON.stringify(row.native),'Original dependency admission changed');}}
function packageManagerScope(root,pm,before){
 const query=args=>{const r=spawnSync(pm.executable,[...pm.args,...args],{cwd:path.join(root,'packages/mobile-app'),env:process.env,encoding:'utf8',timeout:30000,maxBuffer:8*1024**2,stdio:['ignore','pipe','pipe'],shell:false});need(!r.error&&!r.signal&&r.status===0&&!r.stderr,'Original pinned package-manager configuration unavailable');return r.stdout.trim();};
 need(query(['--version'])==='12.6.0','Original native package-manager version differs');
 const config=JSON.parse(query(['config','list','--json'])),normalized=Object.fromEntries(Object.entries(config).map(([k,v])=>[k.replace(/[-_]/g,'').toLowerCase(),v]));
 const modules=normalized.modulesdir,virtual=normalized.virtualstoredir,lockfile=normalized.lockfiledir;
 need((modules===undefined||typeof modules==='string'&&path.resolve(root,modules)===path.join(root,'node_modules'))&&(virtual===undefined||typeof virtual==='string'&&path.resolve(root,virtual)===path.join(root,'node_modules/.pnpm'))&&(lockfile===undefined||typeof lockfile==='string'&&path.resolve(root,lockfile)===root)&&[undefined,false].includes(normalized.enableglobalvirtualstore)&&!Object.entries(normalized).some(([k,v])=>/pnpmfile|configdependencies|packageconfigs/.test(k)&&(v&&typeof v==='object'?Object.keys(v).length:Boolean(v))),'Unreviewed module layout/global store/hooks stay protected');
 const store=query(['store','path']);need(path.isAbsolute(store)&&fs.realpathSync(store)===store&&store===(before?.store||path.join(fs.realpathSync(os.userInfo().homedir),'Library/pnpm/store/v11')),'Original mobile package-manager store differs');
 // Native pnpm serializes nested maps in varying key order. Preserve every
 // JSON value and array position; compare object mappings in stable key order.
 const ordered=value=>Array.isArray(value)?value.map(ordered):value!==null&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,ordered(value[key])])):value;
 return {store,configSha256:hash(Buffer.from(JSON.stringify(ordered(config))))};
}
function originalOwner(root,selected,before){
 const inputs=[...new Map([...selected.inputs,...(before?.manifests||[])].map(row=>[row.path,row])).values()];
 const r=spawnSync('/usr/bin/python3',[path.join(__dirname,'mobile-dependency-transition.py')],{cwd:root,input:JSON.stringify({root,abi:`${process.platform}-${process.arch}-node${process.versions.modules}`,source:process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT,inputs:inputs.map(({bytes,...r})=>r)}),encoding:'utf8',maxBuffer:65536,timeout:100000,stdio:['pipe','pipe','pipe'],env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
 if(r.error||r.signal||r.status!==0||r.stderr){
  let diagnostic;
  try{const d=JSON.parse(r.stderr);const phases=['bootstrap','ancestry','mobile-caller','heavy-lease','input-source','config','native-readers','recheck'],codes=['platform-context','request-bounds','request-shape','source-abi','source-root','ancestry-account','mobile-caller','heavy-owner','mobile-inner','mobile-outer','caller-cwd','lease-namespace','lease-fields','control-shape','control-path','control-bytes','wrapper-bytes','source-head','config-selector','config-fields','config-target','config-unique','ancestry-recheck','config-recheck','source-recheck','lease-recheck','lease-owned-namespace','lease-owned-volume','lease-owned-parent','lease-owned-file','lease-owned-mode','lease-owned-open','lease-owned-bytes','lease-owned-schema','predicate-refused','observation-unavailable'];if(Object.keys(d).sort().join(',')==='code,kind,phase,version'&&d.kind==='aglit-mobile-dependency-admission-refusal-v1'&&d.version===1&&phases.includes(d.phase)&&codes.includes(d.code))diagnostic=d;}catch{}
  throw Error(diagnostic?`Original mobile admission refused (${diagnostic.phase}: ${diagnostic.code}); graph preserved`:'Original mobile dependency ownership/readers unavailable; graph preserved');
 }
 const proof=JSON.parse(r.stdout);need(proof.kind==='aglit-mobile-dependency-transition-admission-v1'&&proof.sourceRoot===root,'Original mobile transition proof differs');return proof;
}
function rerunAdmission(root,selected,before,directory,manager){
 declaredGraph(root,selected,before);packageHealth(root,before);
 const backup=path.join(directory,'original-hoisted');receipt.directory(backup,true);
 need(JSON.stringify(fs.readdirSync(backup).sort())===JSON.stringify(['0.metadata','1.metadata','2.metadata']),'Exact original hoisted controls required for a new rerun');
 const rows=['0.metadata','1.metadata','2.metadata'].map(name=>held(path.join(backup,name))),yaml=require('../sync/types-tooling.cjs').load('yaml');
 const parse=row=>{const docs=yaml.parseAllDocuments(row.bytes.toString('utf8'),{uniqueKeys:true});need(docs.length===1&&!docs[0].errors.length,'Original whole hoisted control required');return docs[0].toJS({maxAliasCount:0});};
 const modules=parse(rows[0]),lock=parse(rows[1]),state=JSON.parse(rows[2].bytes);
 need(modules.nodeLinker==='hoisted'&&modules.packageManager==='pnpm@12.6.0'&&modules.layoutVersion===5&&modules.storeDir===manager.store&&lock.lockfileVersion==='9.0'&&state.projects&&Object.hasOwn(state.projects,root),'Original owned hoisted predecessor controls differ');
 unchanged(rows);return rows;
}
function install(root){
 need(process.platform==='darwin','Mobile graph transition requires the original Darwin native owner');
 const selected=plan(root),before=metadata(root),owner=originalOwner(root,selected,before),pm=nativePackageManager('pnpm'),manager=packageManagerScope(root,pm,before);
 const home=fs.realpathSync(os.userInfo().homedir),parent=path.join(home,'.aglit-ai/mobile-dependency-installs');
 fs.mkdirSync(parent,{recursive:true,mode:0o700});receipt.directory(parent,true);
 const directory=path.join(parent,hash(Buffer.from(root+'\0'+owner.abi)));fs.mkdirSync(directory,{mode:0o700,recursive:true});receipt.directory(directory,true);
 const current=path.join(directory,'current.json'),prior=receipt.read(current);
 if(prior){const value=JSON.parse(prior.bytes);need(Object.keys(value).sort().join(',')==='abi,completedAt,configSha256,inputsSha256,kind,metadataSha256,originalAdmission,sourceCommit,sourceRoot,store,version'&&(value.kind===PROTOCOL&&value.version===2||value.kind==='aglit-mobile-frozen-importers-v1'&&value.version===1)&&value.sourceRoot===root&&value.abi===owner.abi&&/^[a-f0-9]{40}$/.test(value.sourceCommit)&&['inputsSha256','metadataSha256','configSha256'].every(k=>/^[a-f0-9]{64}$/.test(value[k]))&&Number.isFinite(Date.parse(value.completedAt))&&value.originalAdmission?.nativeReadersClosed===true&&value.originalAdmission?.sourceRetirementAuthorized===false&&value.originalAdmission?.sourceRoot===root&&value.originalAdmission?.abi===owner.abi&&before?.linker==='isolated'&&value.store===before.store&&value.metadataSha256===before.sha256,'Existing mobile install protocol changed; preserve original graph');}
 const originalControls=before?.linker==='isolated'&&!prior?rerunAdmission(root,selected,before,directory,manager):[];
 // Save the original whole pnpm manifests before the one admitted layout
 // transition. These are controls only, never another dependency/source tree.
 if(before?.linker==='hoisted'){
  const backup=path.join(directory,'original-hoisted');fs.mkdirSync(backup,{mode:0o700,recursive:true});receipt.directory(backup,true);
  for(const [i,row]of before.rows.entries()){const file=path.join(backup,String(i)+'.metadata'),old=fs.existsSync(file)?held(file):null;if(old)need(old.sha256===row.sha256,'Previous mobile transition remains unresolved');else receipt.exclusive(file,row.bytes);}
 }
 unchanged([...selected.inputs,...originalControls]);if(before){unchanged([...before.rows,...before.manifests]);for(const row of before.membership){need(JSON.stringify(fs.readdirSync(row.path).sort())===JSON.stringify(row.names),'Original dependency entry membership changed');for(const entry of row.entries){const file=path.join(row.path,entry.name);need(JSON.stringify(fingerprint(fs.lstatSync(file,{bigint:true})))===JSON.stringify(entry.native)&&(entry.link===null||fs.readlinkSync(file)===entry.link),'Original dependency member occurrence changed');}}}receipt.unchanged(current,prior);
 // An unprotocolled isolated graph is only admitted for a NEW real command.
 // Keep its whole controls and admission; this never completes the earlier failure.
 let attempt;
 if(originalControls.length){
  attempt=path.join(directory,'rerun-'+randomUUID());fs.mkdirSync(attempt,{mode:0o700});receipt.directory(attempt,true);
  for(const [i,row]of before.rows.entries())receipt.exclusive(path.join(attempt,String(i)+'.metadata'),row.bytes);
  receipt.exclusive(path.join(attempt,'rerun-required.json'),JSON.stringify({kind:'aglit-mobile-declared-root-rerun-required-v2',version:2,sourceRoot:root,abi:owner.abi,sourceCommit:owner.sourceCommit,inputsSha256:selected.inputsSha256,beforeMetadataSha256:before.sha256,originalControls:originalControls.map(({bytes,...row})=>row),originalAdmission:owner,previousInstallationCompleted:false,requiresNewPackageManagerSuccess:true})+'\n');
 }
 // The existing heavy/lane owner remains held throughout this exact supported
 // package-manager command. No force, cleanup fallback or metadata edits.
 const r=spawnSync(pm.executable,[...pm.args,...selected.args],{cwd:path.join(root,'packages/mobile-app'),env:process.env,stdio:'inherit',shell:false});
 if(r.error||r.signal||r.status!==0)throw Object.assign(Error('Scoped mobile frozen install failed; original command/metadata retained'),{exitCode:r.status===75?75:1});
 unchanged([...selected.inputs,...originalControls]);const after=metadata(root);
 need(after?.store===manager.store,'Mobile install changed the original store; preserve it for diagnosis');declaredGraph(root,selected,after);packageHealth(root,after);
 need(JSON.stringify(packageManagerScope(root,pm,after))===JSON.stringify(manager),'Original package-manager configuration changed');
 const finalOwner=originalOwner(root,selected,after);
 for(const key of ['sourceRoot','sourceCommit','abi','target','mobileOwner','heavyOwner'])need(JSON.stringify(finalOwner[key])===JSON.stringify(owner[key]),'Original mobile install owner changed');
 unchanged([...selected.inputs,...after.rows,...after.manifests,...originalControls]);
 if(attempt)receipt.exclusive(path.join(attempt,'new-command-complete.json'),JSON.stringify({kind:'aglit-mobile-declared-root-new-command-complete-v2',sourceCommit:owner.sourceCommit,metadataSha256:after.sha256,originalAdmission:finalOwner,packageManagerReturnedZero:true,previousInstallationCompleted:false})+'\n');
 const value={kind:PROTOCOL,version:2,sourceRoot:root,abi:owner.abi,sourceCommit:owner.sourceCommit,inputsSha256:selected.inputsSha256,metadataSha256:after.sha256,store:after.store,configSha256:manager.configSha256,originalAdmission:owner,completedAt:new Date().toISOString()};
 receipt.replace(current,JSON.stringify(value)+'\n',prior);return {status:0};
}
module.exports={PROTOCOL,IMPORTERS,plan,install};
if(require.main===module){try{need(process.argv.length===2,'Use the original mobile build command');install(path.resolve(__dirname,'../..'));}catch(e){console.error(e.message);process.exitCode=e.exitCode===75?75:1;}}
