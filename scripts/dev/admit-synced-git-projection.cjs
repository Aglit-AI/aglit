#!/usr/bin/env node
'use strict';
// Attach original local Git custody to existing synchronized bytes. Never checkout.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const markerName='folder-sync-git-projection.json';
function need(ok,message='Owned original Git projection required'){if(!ok)throw Error(message);}
function git(common,args,cwd){const env={...process.env};for(const key of Object.keys(env))if(key.startsWith('GIT_'))delete env[key];env.GIT_NO_LAZY_FETCH='1';env.GIT_TERMINAL_PROMPT='0';return execFileSync('git',[...(common?['--git-dir='+common]:[]),'-c','maintenance.auto=false','-c','gc.auto=0',...args],{cwd,env,encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:16*1024*1024}).trim();}
function ownedDirectory(file){
 const stat=fs.lstatSync(file);need(stat.isDirectory()&&!stat.isSymbolicLink()&&fs.realpathSync.native(file)===file);
 if(process.platform==='win32')require('../deploy/customer-controller-windows-custody.cjs').admitWindowsDirectory(file,false);
 else need(stat.uid===process.getuid()&&!(stat.mode&0o022));
}
function digest(file){return fs.existsSync(file)?crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'):null;}
function preserveSnapshot(common){
 return {refs:git(common,['for-each-ref','--format=%(refname) %(objectname)']),index:digest(path.join(common,'index')),config:digest(path.join(common,'config')),
 administrative:fs.existsSync(path.join(common,'worktrees'))?Object.fromEntries(fs.readdirSync(path.join(common,'worktrees')).map(name=>[name,Object.fromEntries(['HEAD','index','gitdir','commondir','locked','config.worktree'].map(file=>[file,digest(path.join(common,'worktrees',name,file))]))])):{},
 worktrees:git(common,['worktree','list','--porcelain']).split('\n\n').filter(Boolean).map(block=>({block,gitdir:null}))};
}
function admitProjection({source,common,commit}){
 for(const file of [source,common])need(typeof file==='string'&&path.isAbsolute(file)&&path.resolve(file)===file&&!/[\0\r\n]/.test(file));
 need(/^[a-f0-9]{40}$/.test(commit));ownedDirectory(source);ownedDirectory(common);
 need(!fs.existsSync(path.join(source,'.git')),'Existing source Git metadata must be preserved');
 const actualCommon=path.resolve(git(common,['rev-parse','--path-format=absolute','--git-common-dir']));need(actualCommon===common);
 need(git(common,['rev-parse',commit+'^{commit}'])===commit);
 // Verify index tree closure before writing even the local intent. Import any
 // missing reviewed objects explicitly; never prompt for promisor credentials.
 git(common,['ls-tree','-r','-z',commit]);
 const before=preserveSnapshot(common),dev=path.join(source,'.dev');
 if(!fs.existsSync(dev))fs.mkdirSync(dev,{mode:0o700});ownedDirectory(dev);
 const marker=path.join(dev,markerName),value={kind:'aglit-local-git-projection-v1',source,common,commit};
 need(!fs.existsSync(marker),'Existing projection intent requires explicit recovery; preserve metadata');
 // Install this before Git becomes visible. The sync scanner continues to walk
 // the original filesystem inventory, independent of Git ignore/index changes.
 fs.writeFileSync(marker,JSON.stringify(value)+'\n',{flag:'wx',mode:0o600});
 const temporary=path.join(dev,'git-admission-'+crypto.randomUUID());
 git(common,['worktree','add','--detach','--no-checkout',temporary,commit]);
 let worktreeConfig=false;try{worktreeConfig=git(common,['config','--type=bool','--get','extensions.worktreeConfig'])==='true';}catch(error){if(error.status!==1)throw error;}
 if(worktreeConfig){
  // A bare archive with worktreeConfig enabled otherwise propagates bare=true.
  // Change ONLY this newly allocated worktree config, never common/other indexes.
  git(null,['-C',temporary,'config','--worktree','core.bare','false']);
  git(null,['-C',temporary,'config','--worktree','core.worktree',source]);
 }
 // --no-checkout leaves no index. Initialize ONLY this new worktree's private
 // index; read-tree without -u cannot write, delete or rename working files.
 git(null,['-C',temporary,'read-tree',commit]);
 const pointer=path.join(temporary,'.git'),pointerBytes=fs.readFileSync(pointer,'utf8');
 need(/^gitdir: [^\r\n]+\n?$/.test(pointerBytes));
 const administrative=path.resolve(temporary,pointerBytes.slice(8).trim());ownedDirectory(administrative);
 need(path.dirname(administrative)===path.join(common,'worktrees'));
 fs.renameSync(pointer,path.join(source,'.git'));
 git(common,['worktree','repair',source]);
 need(path.resolve(git(null,['-C',source,'rev-parse','--show-toplevel']))===source);
 need(path.resolve(source,git(null,['-C',source,'rev-parse','--git-common-dir']))===common);
 need(git(null,['-C',source,'rev-parse','HEAD'])===commit);
 need(git(null,['-C',source,'ls-files','-z']).length>0);
 const after=preserveSnapshot(common);need(before.refs===after.refs&&before.index===after.index&&before.config===after.config,'Original refs/index changed; preserve all metadata');
 for(const [name,metadata]of Object.entries(before.administrative))need(JSON.stringify(after.administrative[name])===JSON.stringify(metadata),'Existing linked index or administrative data changed; preserve all metadata');
 for(const original of before.worktrees)need(after.worktrees.some(v=>v.block===original.block),'Existing linked worktree changed; preserve all metadata');
 fs.rmdirSync(temporary);
 return {kind:value.kind,source,common,commit,administrative,workingFilesChanged:false};
}
if(require.main===module){
 try{const args=process.argv.slice(2);need(args.length===6&&args[0]==='--source'&&args[2]==='--git-common-dir'&&args[4]==='--commit');console.log(JSON.stringify(admitProjection({source:args[1],common:args[3],commit:args[5]})));}
 catch(error){console.error(error.message+'; do not remove source, marker or Git administrative state');process.exitCode=1;}
}
module.exports={admitProjection,markerName};
