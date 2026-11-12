'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {resetGeneratedServerOutput}=require('./server-output.cjs');

function fixture(t){
 const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'staging-server-output-')));
 t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const pipelines=path.join(base,'pipelines');fs.mkdirSync(pipelines);
 function checkout(name){const root=path.join(pipelines,name),dist=path.join(root,'packages/server/dist');fs.mkdirSync(dist,{recursive:true});fs.writeFileSync(path.join(dist,'retained'),'original');return {root,dist};}
 return {base,pipelines,checkout};
}

test('independent generated checkouts rebuild without deleting their sibling output',t=>{
 const {pipelines,checkout}=fixture(t),old=checkout('public-api/source'),next=checkout('staging-environment/source');
 const shared=path.join(pipelines,'public-api-staging');fs.mkdirSync(shared);
 const marker=path.join(shared,'server-build-owner.json');fs.writeFileSync(marker,JSON.stringify({sourceDirectory:old.root}));
 resetGeneratedServerOutput(next.root,pipelines);
 assert.equal(fs.existsSync(next.dist),false);
 assert.equal(fs.readFileSync(path.join(old.dist,'retained'),'utf8'),'original');
 assert.equal(JSON.parse(fs.readFileSync(marker,'utf8')).sourceDirectory,old.root);
 resetGeneratedServerOutput(next.root,pipelines); // a fresh checkout needs no prior marker
});

test('authored checkout and sibling-prefix paths retain their output',t=>{
 const {base,pipelines}=fixture(t);
 for(const name of ['authored','pipelines-other/source']){
  const root=path.join(base,name),dist=path.join(root,'packages/server/dist');fs.mkdirSync(dist,{recursive:true});
  assert.throws(()=>resetGeneratedServerOutput(root,pipelines),/Generated local\/Pipeline/);
  assert.equal(fs.existsSync(dist),true);
 }
});

test('linked generated checkout and linked dist preserve the original target',t=>{
 const {pipelines,checkout}=fixture(t),original=checkout('original/source'),linked=path.join(pipelines,'linked');
 fs.symlinkSync(original.root,linked,'dir');
 assert.throws(()=>resetGeneratedServerOutput(linked,pipelines),/Generated local\/Pipeline/);
 const other=checkout('other/source');fs.rmSync(other.dist,{recursive:true});fs.symlinkSync(original.dist,other.dist,'dir');
 assert.throws(()=>resetGeneratedServerOutput(other.root,pipelines),/Original generated server output/);
 assert.equal(fs.readFileSync(path.join(original.dist,'retained'),'utf8'),'original');
});

test('dangling output links are rejected rather than followed or ignored',t=>{
 const {pipelines,checkout}=fixture(t),current=checkout('current/source');
 fs.rmSync(current.dist,{recursive:true});fs.symlinkSync(path.join(current.root,'missing'),current.dist,'dir');
 assert.throws(()=>resetGeneratedServerOutput(current.root,pipelines),/Original generated server output/);
 assert.equal(fs.lstatSync(current.dist).isSymbolicLink(),true);
});
