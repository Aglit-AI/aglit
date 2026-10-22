'use strict';
// Explicit manual, nondeleting recovery of original Pipeline program storage.
// Run beneath the original with-heavy-deploy-lease maintenance wrapper.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process'),{DatabaseSync}=require('node:sqlite');
const need=(v,m)=>{if(!v)throw Error(m);},sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const args=process.argv.slice(2),mode=args.pop(),dry=mode==='--dry-run';
const includeSelected=args.at(-1)==='--include-selected';if(includeSelected)args.pop();
need(process.platform==='win32'&&process.arch==='x64'&&args.length===3,'Original Windows Pipeline config, build UUID and evidence directory required');
const [configArg,id,evidenceArg]=args;const configFile=path.resolve(configArg),evidence=path.resolve(evidenceArg);
need(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id),'Exact original build UUID required');
// Explicit --apply is required; never make omission of --dry-run destructive.
need(dry||mode==='--apply','Explicit preview or apply required');
function canonical(p){need(path.isAbsolute(p)&&path.resolve(p)===p&&fs.realpathSync(p).toLowerCase()===p.toLowerCase(),'Canonical original path required');for(let c=p;;c=path.dirname(c)){need(!fs.lstatSync(c).isSymbolicLink(),'Aliased path protected');if(path.dirname(c)===c)break;}}
function held(p,max=65536){canonical(p);const s=fs.lstatSync(p);need(s.isFile()&&s.nlink===1&&s.size>0&&s.size<=max,'Bounded original control required');const bytes=fs.readFileSync(p);return {p,bytes,hash:sha(bytes)};}
function unchanged(r){need(held(r.p,Math.max(65536,r.bytes.length)).hash===r.hash,'Original Pipeline selector changed');}
const config=held(configFile),c=JSON.parse(config.bytes);need(c.branch==='master'&&Array.isArray(c.targets),'Original Pipeline config required');
const target=c.targets.find(t=>t.id==='desktop-app-win');need(target&&target.package==='packages/desktop-app'&&target.platform==='win32','Original Desktop producer required');
c.stateDirectory=path.resolve(c.stateDirectory);const controllerSource=path.resolve(target.directory);canonical(controllerSource);canonical(c.stateDirectory);canonical(evidence);
for(let p=evidence;;p=path.dirname(p)){need(!fs.existsSync(path.join(p,'.git')),'Evidence must remain outside Git');if(path.dirname(p)===p)break;}
const native=require(path.join(controllerSource,'scripts/deploy/pipeline-windows-private.cjs'));native.admitPrivateDirectory(c.stateDirectory);
const capsule=path.join(os.homedir(),'.aglit-ai/release-artifacts/.package-operations-desktop-app',id);
const operation=held(path.join(capsule,'operation.json')),o=JSON.parse(operation.bytes);
const source=path.resolve(o.sourceRoot);need(typeof o.sourceRoot==='string'&&/^C:\/p\/(?:pcd-c1f2e71a\/t-(?:r|new)-20261022|aglit-cd\/d[2346])$/.test(source.split(path.sep).join('/')),'Reviewed original producer source required');canonical(source);
const workspace=path.join(source,'release','github-build-'+id),program=path.join(workspace,'artifacts/win-unpacked/resources/app.asar');
need(o.kind==='aglit-native-package-build-operation-v1'&&o.version===1&&o.id===id&&o.packageName==='desktop-app'&&o.platform==='win'&&path.resolve(o.sourceRoot)===source&&o.outputSuffix===id&&path.resolve(o.stateFile)===path.join(source,'.deploy-state/desktop-app-package.json')&&o.state==='built'&&Number.isFinite(Date.parse(o.finishedAt))&&path.resolve(o.plannedOutputs.workspace)===workspace,'Original completed producer binding required');
const built=held(path.join(capsule,'built-package-receipt.json'));need(built.hash===o.builtReceiptSha256,'Original built receipt changed');
const b=JSON.parse(built.bytes);need(path.resolve(b.directory)===path.join(workspace,'artifacts')&&b.source===o.source&&b.platform==='win','Original output receipt required');
const selected=held(path.join(source,'.deploy-state/desktop-app-package.json'));
const isSelected=path.resolve(JSON.parse(selected.bytes).directory)===path.resolve(b.directory);
need(!isSelected||includeSelected,'Current selected program requires explicit lossless compression selection');
canonical(program);
const dbs=[],lockRoot=path.join(os.homedir(),'.aglit-ai/pipeline/artifacts/.retention-lock');let lockOwned=false,owner;
try{
 // Existing SQLite locks, never a fabricated idle marker or scheduled-task state.
 for(const name of ['runner-lock.sqlite','recovery.sqlite']){const file=path.join(c.stateDirectory,name);canonical(file);const s=fs.lstatSync(file);need(s.isFile()&&s.nlink===1,'Original producer lease required');const db=new DatabaseSync(file);dbs.push(db);db.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');}
 const leaseRoot=process.env.AGLIT_HEAVY_DEPLOY_LOCK_ROOT;need(leaseRoot&&process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID,'Original heavy maintenance wrapper required');
 const lease=JSON.parse(fs.readFileSync(path.join(leaseRoot,'build.lease/owner.json')));need(lease.pid===Number(process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID),'Original maintenance lease changed');
 canonical(path.dirname(lockRoot));fs.mkdirSync(lockRoot);lockOwned=true;owner=Buffer.from(JSON.stringify({pid:process.pid,token:crypto.randomUUID()}));fs.writeFileSync(path.join(lockRoot,'owner.json'),owner,{flag:'wx'});
 for(const r of [config,operation,built,selected])unchanged(r);
 const proof=path.join(evidence,id+'.json');need(!fs.existsSync(proof),'Original compression intent requires reconciliation');
 const selection={kind:'pipeline-program-compression-selection-v1',id,program,isSelected,configSha256:config.hash,operationSha256:operation.hash,builtReceiptSha256:built.hash,selectorPath:selected.p,beforeSelectorSha256:selected.hash};
 if(!dry)fs.writeFileSync(proof+'.selection.json',JSON.stringify(selection)+'\n',{flag:'wx'});
 const inspector=path.join(__dirname,'inspect-managed-windows-deployment.ps1');const helper=path.join(__dirname,'compress-pipeline-windows-program.ps1');
 const r=spawnSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-File',helper,'-Program',program,'-Inspector',inspector,'-Evidence',proof,...(dry?['-DryRun']:[])],{encoding:'utf8',windowsHide:true,maxBuffer:65536});
 need(!r.error&&r.status===0,'Native compression failed; preserve original evidence');for(const item of [config,operation,built,selected])unchanged(item);if(!dry)fs.writeFileSync(proof+'.selection.receipt.json',JSON.stringify({...selection,kind:'pipeline-program-compression-selection-preserved-v1',afterSelectorSha256:held(selected.p).hash})+'\n',{flag:'wx'});process.stdout.write(r.stdout);
}finally{if(lockOwned){need(fs.readFileSync(path.join(lockRoot,'owner.json')).equals(owner),'Original collector lock changed');fs.unlinkSync(path.join(lockRoot,'owner.json'));fs.rmdirSync(lockRoot);}for(const db of dbs.reverse())db.close();}
