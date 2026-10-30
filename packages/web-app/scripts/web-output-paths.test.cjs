'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm');
const fixture=path.join(os.homedir(),'.aglit-ai','pipelines','maintenance','homepage','output-contract-test');
fs.mkdirSync(fixture,{mode:0o700});
test.after(()=>fs.rmSync(fixture,{recursive:true,force:true}));
function load(name){
 const fixtureHome=path.join(fixture,name);fs.mkdirSync(fixtureHome,{mode:0o700});
 const module={exports:{}};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'web-output-paths.cjs'),'utf8'),{module,process,require:id=>id==='node:os'?{homedir:()=>fixtureHome}:require(id)});
 return{paths:module.exports,fixtureHome};
}
test('builds reuse fixed real Pipeline directories',()=>{
 const{paths,fixtureHome}=load('reuse');const first=paths.outputDirectory('website',true),inode=fs.statSync(first).ino;
 assert.equal(first,path.join(fixtureHome,'.aglit-ai','pipelines','web-app','current','dist'));
 assert.equal(paths.outputDirectory('website'),first);assert.equal(fs.statSync(first).ino,inode);
 assert.equal(paths.outputDirectory('app',true),path.join(fixtureHome,'.aglit-ai','pipelines','web-app','current','dist-app'));
 assert.ok(paths.viteCacheDirectory('website').startsWith(path.join(fixtureHome,'.aglit-ai','pipelines','web-app','cache')+path.sep));
 assert.throws(()=>paths.outputDirectory('unknown',true),/Exact Web surface required/);
});
for(const dangling of [false,true])test('rejects '+(dangling?'dangling ':'')+'directory symlinks before writing',()=>{
 const{paths,fixtureHome}=load(dangling?'dangling':'symlink'),pipeline=path.join(fixtureHome,'.aglit-ai','pipelines'),outside=path.join(fixtureHome,'outside');
 fs.mkdirSync(pipeline,{recursive:true});if(!dangling)fs.mkdirSync(outside);
 fs.symlinkSync(outside,path.join(pipeline,'web-app'));
 assert.throws(()=>paths.outputDirectory('website',true),/Canonical.*Web output directory required/);
 if(!dangling)assert.deepEqual(fs.readdirSync(outside),[]);else assert.equal(fs.existsSync(outside),false);
});
