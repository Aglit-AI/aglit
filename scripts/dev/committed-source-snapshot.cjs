'use strict';
// Dev's fallback build input: the checked-out branch's committed tree, kept
// outside the shared checkout. When one agent's uncommitted work breaks the
// working-tree build, the watcher compiles this snapshot instead so committed
// changes still reach Dev. It has its own index, never moves a ref and never
// touches the checkout's files. Installed dependencies are reused through
// symlinks; workspace package links point at the snapshot's own packages.
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');

function git(source,args,env){
 const result=spawnSync('/usr/bin/git',['-C',source,...args],{encoding:'utf8',env:{...process.env,...env},maxBuffer:64*1024**2});
 if(result.error)throw result.error;
 if(result.status!==0)throw Error('git '+args.join(' ')+' failed: '+String(result.stderr||'').trim().split('\n')[0]);
 return result.stdout.trim();
}
function inside(parent,file){const relative=path.relative(parent,file);return Boolean(relative)&&!relative.startsWith('..')&&!path.isAbsolute(relative);}

// Mirror one node_modules directory. Third-party entries link to the installed
// copy; links into this repository's workspace packages link into the snapshot.
function relink(sourceModules,snapshotModules,source,snapshot){
 fs.rmSync(snapshotModules,{recursive:true,force:true});
 fs.mkdirSync(snapshotModules,{recursive:true});
 for(const name of fs.readdirSync(sourceModules)){
  // pnpm keeps per-install task state here and refuses a symlinked copy; the
  // snapshot gets its own.
  if(name.startsWith('.pnpm-task-run-state'))continue;
  const from=path.join(sourceModules,name),to=path.join(snapshotModules,name),stat=fs.lstatSync(from);
  if(name.startsWith('@')&&stat.isDirectory()){relink(from,to,source,snapshot);continue;}
  let target=from;
  if(stat.isSymbolicLink()){
   try{target=fs.realpathSync(from);}catch{continue;}
   if(inside(source,target)&&!path.relative(source,target).split(path.sep).includes('node_modules'))
    target=path.join(snapshot,path.relative(source,target));
  }
  fs.symlinkSync(target,to);
 }
}

// `commit` defaults to the checkout's HEAD; verify-merge-tree.cjs passes a
// merge it has not published yet.
function prepareCommittedSource({source,root,commit:wanted='HEAD'}){
 const snapshot=path.join(root,'committed-source');
 const commit=git(source,['rev-parse','--verify',wanted+'^{commit}']);
 fs.mkdirSync(snapshot,{recursive:true,mode:0o700});
 // The snapshot is its own minimal repository (no hooks, objects borrowed from
 // the checkout) so build steps that ask Git for HEAD or status get answers for
 // the snapshot and can never reach the shared checkout's index or refs.
 if(!fs.existsSync(path.join(snapshot,'.git'))){
  git(snapshot,['init','-q','--template=']);
  const objects=path.resolve(source,git(source,['rev-parse','--git-common-dir']),'objects');
  fs.mkdirSync(path.join(snapshot,'.git/objects/info'),{recursive:true});
  fs.writeFileSync(path.join(snapshot,'.git/objects/info/alternates'),objects+'\n');
 }
 git(snapshot,['update-ref','--no-deref','HEAD',commit]);
 // --reset -u rewrites tracked files to the commit and removes deleted ones;
 // ignored build outputs stay as a compile cache.
 git(snapshot,['read-tree','--reset','-u','HEAD']);
 const modules=['node_modules'];
 for(const parent of ['packages','packages/sdk']){
  let names=[];try{names=fs.readdirSync(path.join(source,parent));}catch{}
  for(const name of names){
   const relative=path.join(parent,name,'node_modules');
   if(fs.existsSync(path.join(source,relative))&&fs.existsSync(path.join(snapshot,parent,name)))modules.push(relative);
  }
 }
 for(const relative of modules)relink(path.join(source,relative),path.join(snapshot,relative),source,snapshot);
 return {snapshot,commit};
}

module.exports={prepareCommittedSource};
if(require.main===module){
 const [source,root]=process.argv.slice(2);
 console.log(JSON.stringify(prepareCommittedSource({source:path.resolve(source),root:path.resolve(root)})));
}
