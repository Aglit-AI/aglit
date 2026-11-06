'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
const {withFrozenHostDevelopmentSource}=require('./frozen-host-development-source.cjs');
const {buildSourceDirectory}=require('../../packages/pipeline-app/src/pipeline-build-source.cjs');
const options={skip:process.platform==='win32'||process.getuid?.()===0};
function git(root,...args){return cp.execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();}
function fixture(t){
 const temp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'frozen-host-source-')));t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
 const repository=path.join(temp,'original'),cacheRoot=path.join(temp,'cache');fs.mkdirSync(repository,{mode:0o700});git(repository,'init');git(repository,'config','user.name','Scratch');git(repository,'config','user.email','scratch@example.invalid');
 fs.writeFileSync(path.join(repository,'package.json'),'{"name":"native-source-fixture","private":true}');fs.writeFileSync(path.join(repository,'input.txt'),'published bytes');git(repository,'add','.');git(repository,'commit','-m','published');
 const sourceCommit=git(repository,'rev-parse','HEAD');git(repository,'remote','add','origin',repository);git(repository,'update-ref','refs/remotes/origin/master',sourceCommit);
 fs.writeFileSync(path.join(repository,'input.txt'),'unrelated authored change');fs.writeFileSync(path.join(repository,'authored.txt'),'private authored work');
 return {repository,cacheRoot,sourceCommit,dependencyRoot:repository,install:false};
}
test('real frozen source preparation preserves dirty authoring tree and reuses its owned projection',options,async t=>{
 const f=fixture(t),before=git(f.repository,'status','--porcelain');let inode;
 for(let i=0;i<2;i++)await withFrozenHostDevelopmentSource(f,async({source,sourceCommit})=>{
  assert.equal(sourceCommit,f.sourceCommit);assert.equal(git(source,'rev-parse','HEAD'),f.sourceCommit);assert.equal(git(source,'status','--porcelain','--untracked-files=no'),'');
  assert.equal(fs.readFileSync(path.join(source,'input.txt'),'utf8'),'published bytes');assert(!fs.existsSync(path.join(source,'authored.txt')));
  const current=fs.statSync(path.join(source,'input.txt')).ino;if(inode)assert.equal(current,inode);inode=current;
 });
 assert.equal(git(f.repository,'status','--porcelain'),before);assert.equal(fs.readFileSync(path.join(f.repository,'input.txt'),'utf8'),'unrelated authored change');
});
test('authored edits in an existing projection are retained instead of reset',options,async t=>{
 const f=fixture(t);await withFrozenHostDevelopmentSource(f,async()=>{});
 const source=buildSourceDirectory(f.cacheRoot),file=path.join(source,'input.txt');fs.writeFileSync(file,'unexpected authored projection work');
 await assert.rejects(withFrozenHostDevelopmentSource(f,async()=>assert.fail('must not build from changed input')));
 assert.equal(fs.readFileSync(file,'utf8'),'unexpected authored projection work');
});
test('an interrupted or live source lock is never stolen or removed',options,async t=>{
 const f=fixture(t),parent=path.dirname(buildSourceDirectory(f.cacheRoot)),lock=path.join(parent,'native-development.lock');fs.mkdirSync(lock,{recursive:true,mode:0o700});
 const owner=path.join(lock,'owner.json');fs.writeFileSync(owner,'original predecessor',{mode:0o600});
 await assert.rejects(withFrozenHostDevelopmentSource(f,async()=>assert.fail('occupied source')));
 assert.equal(fs.readFileSync(owner,'utf8'),'original predecessor');
});

test('a rejected next revision does not poison the last completed source receipt',options,async t=>{
 const f=fixture(t);await withFrozenHostDevelopmentSource(f,async()=>{});
 git(f.repository,'add','input.txt');git(f.repository,'commit','-m','not yet published');
 const unpublished=git(f.repository,'rev-parse','HEAD');
 await assert.rejects(withFrozenHostDevelopmentSource({...f,sourceCommit:unpublished},async()=>assert.fail('unpublished revision')));
 await withFrozenHostDevelopmentSource(f,async({source})=>assert.equal(git(source,'rev-parse','HEAD'),f.sourceCommit));
});
