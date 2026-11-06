'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{execFileSync}=require('node:child_process');
const {admitProjection}=require('./admit-synced-git-projection.cjs');
const {FolderSyncCore}=require('../../packages/desktop-app/api/src/services/devices/folder-sync-core.cjs');
function git(cwd,...args){return execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();}
function fixture(t){
 const temp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'git-projection-')));t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
 const original=path.join(temp,'original'),source=path.join(temp,'source');fs.mkdirSync(original);fs.mkdirSync(source);
 git(original,'init');git(original,'config','user.name','Scratch');git(original,'config','user.email','scratch@example.invalid');
 fs.writeFileSync(path.join(original,'tracked.txt'),'baseline');fs.writeFileSync(path.join(original,'.gitignore'),'ignored.txt\n');git(original,'add','.');git(original,'commit','-m','baseline');
 const commit=git(original,'rev-parse','HEAD'),common=path.join(original,'.git');
 fs.writeFileSync(path.join(original,'tracked.txt'),'staged original authored work');git(original,'add','tracked.txt');
 const linked=path.join(temp,'linked');git(original,'worktree','add','--detach',linked,commit);fs.writeFileSync(path.join(linked,'tracked.txt'),'linked dirty work');git(linked,'add','tracked.txt');
 fs.writeFileSync(path.join(source,'tracked.txt'),'synchronized current bytes');fs.writeFileSync(path.join(source,'.gitignore'),'ignored.txt\n');fs.writeFileSync(path.join(source,'ignored.txt'),'already shared gitless bytes');
 return {source,common,commit,original,linked};
}
test('attaches only metadata, preserving synchronized bytes, original index and linked staged work',t=>{
 const f=fixture(t),originalIndex=fs.readFileSync(path.join(f.common,'index')),linkedIndex=fs.readFileSync(git(f.linked,'rev-parse','--git-path','index'));
 const before=fs.statSync(path.join(f.source,'tracked.txt')),result=admitProjection(f);
 assert.equal(result.workingFilesChanged,false);assert.equal(fs.statSync(path.join(f.source,'tracked.txt')).ino,before.ino);
 assert.equal(fs.readFileSync(path.join(f.source,'tracked.txt'),'utf8'),'synchronized current bytes');
 assert.deepEqual(fs.readFileSync(path.join(f.common,'index')),originalIndex);assert.deepEqual(fs.readFileSync(git(f.linked,'rev-parse','--git-path','index')),linkedIndex);
 assert.equal(git(f.source,'rev-parse','HEAD'),f.commit);assert.equal(git(f.source,'show','HEAD:tracked.txt'),'baseline');assert.match(git(f.source,'diff','--','tracked.txt'),/synchronized current bytes/);
});
test('scanner inventory stays identical when projection Git metadata appears',async t=>{
 const f=fixture(t),core=new FolderSyncCore({root:path.dirname(f.source),profile:'scratch'}),record={folder:{path:f.source,excludes:[]}};
 const before=await core.scan(record);admitProjection(f);const after=await core.scan(record);
 assert.deepEqual(after.files.map(v=>[v.path,v.hash]),before.files.map(v=>[v.path,v.hash]));assert(after.files.some(v=>v.path==='ignored.txt'));
});
test('existing source metadata is never replaced',t=>{
 const f=fixture(t);git(f.source,'init');const original=fs.readFileSync(path.join(f.source,'.git','HEAD'));assert.throws(()=>admitProjection(f));assert.deepEqual(fs.readFileSync(path.join(f.source,'.git','HEAD')),original);
});

test('existing bare archive admits the projection without a second source checkout',t=>{
 const f=fixture(t),bare=path.join(path.dirname(f.source),'archive.git');git(f.original,'clone','--bare',f.original,bare);git(bare,'config','extensions.worktreeConfig','true');const refs=git(bare,'for-each-ref','--format=%(refname) %(objectname)');
 const result=admitProjection({...f,common:bare});assert.equal(result.common,bare);assert.equal(git(bare,'for-each-ref','--format=%(refname) %(objectname)'),refs);assert.equal(fs.readFileSync(path.join(f.source,'tracked.txt'),'utf8'),'synchronized current bytes');
});

test('missing baseline tree fails before any projection metadata appears',t=>{
 const f=fixture(t),text='tree '+'f'.repeat(40)+'\nauthor Scratch <scratch@example.invalid> 1700000000 +0000\ncommitter Scratch <scratch@example.invalid> 1700000000 +0000\n\nmissing tree\n';
 const commit=execFileSync('git',['hash-object','-t','commit','-w','--stdin'],{cwd:f.original,input:text,encoding:'utf8'}).trim();
 assert.throws(()=>admitProjection({...f,commit}));assert(!fs.existsSync(path.join(f.source,'.git')));assert(!fs.existsSync(path.join(f.source,'.dev')));assert.equal(fs.readFileSync(path.join(f.source,'tracked.txt'),'utf8'),'synchronized current bytes');
});
