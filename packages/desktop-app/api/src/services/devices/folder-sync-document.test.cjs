'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const A=require('@automerge/automerge'),{FolderDocument}=require('./folder-sync-document.cjs');
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
function manifest(bytes,extra={}){const blocks=[];for(let offset=0;offset<bytes.length;offset+=65536)blocks.push(hash(bytes.subarray(offset,offset+65536)));return {path:'test.txt',deleted:false,executable:false,size:bytes.length,hash:hash(bytes),blocks,...extra};}
function concurrent(leftEntry,rightEntry,leftBytes,rightBytes,Document=FolderDocument){
 const seed=new Document(),left=new Document(seed.save()),right=new Document(seed.save());
 left.update([{entry:leftEntry,bytes:leftBytes}]);right.update([{entry:rightEntry,bytes:rightBytes}]);
 left.doc=A.merge(left.doc,right.doc);return left;
}
const key=Buffer.from('test.txt').toString('base64url');
test('identical concurrent writes retain causal history without a file conflict',()=>{
 const bytes=Buffer.from('same file bytes'),entry=manifest(bytes),doc=concurrent(entry,entry,bytes,bytes);
 assert.equal(Object.keys(A.getConflicts(doc.doc.files,key)).length,2);
 const heads=doc.heads(),changes=A.getAllChanges(doc.doc).length;
 const result=doc.entries()[0];assert.deepEqual(result.versions,[]);assert.deepEqual(doc.bytes(result.entry),bytes);
 assert.equal(doc.heads(),heads);assert.equal(A.getAllChanges(doc.doc).length,changes);
 assert.equal(Object.keys(A.getConflicts(doc.doc.files,key)).length,2);
 assert.deepEqual(new FolderDocument(doc.save()).entries()[0].versions,[]);
});
test('manifest property insertion order does not create a semantic conflict',()=>{
 const bytes=Buffer.from('same'),entry=manifest(bytes),reordered=Object.fromEntries(Object.entries(entry).reverse());
 const doc=concurrent(entry,reordered,bytes,bytes);assert.deepEqual(doc.entries()[0].versions,[]);
});
test('different file bytes still require explicit conflict resolution',()=>{
 const a=Buffer.from('one'),b=Buffer.from('two'),doc=concurrent(manifest(a),manifest(b),a,b);
 assert.equal(doc.entries()[0].versions.length,2);assert.equal(new Set(doc.entries()[0].versions.map(value=>value.hash)).size,2);
});
test('deletion versus retained content remains a real conflict',()=>{
 const bytes=Buffer.from('keep'),deleted={path:'test.txt',deleted:true,executable:false,size:0,hash:'',blocks:[]};
 const doc=concurrent(manifest(bytes),deleted,bytes,undefined);assert.equal(doc.entries()[0].versions.length,2);
 assert.deepEqual(new Set(doc.entries()[0].versions.map(value=>value.deleted)),new Set([false,true]));
});
test('executable-only differences remain a real conflict',()=>{
 const bytes=Buffer.from('same'),entry=manifest(bytes),doc=concurrent(entry,{...entry,executable:true},bytes,bytes);
 assert.equal(doc.entries()[0].versions.length,2);assert.deepEqual(new Set(doc.entries()[0].versions.map(value=>value.executable)),new Set([false,true]));
});
test('equal whole-file hashes cannot hide different block manifests or extension fields',()=>{
 const bytes=Buffer.concat([Buffer.alloc(65536,1),Buffer.from([2])]),entry=manifest(bytes);
 const blocks=concurrent(entry,{...entry,blocks:[...entry.blocks].reverse()},bytes,bytes);
 assert.equal(blocks.entries()[0].versions.length,2);
 const extended=concurrent({...entry,extension:'left'},{...entry,extension:'right'},bytes,bytes);
 assert.equal(extended.entries()[0].versions.length,2);
});

if(process.env.AGLIT_SYNC_DOCUMENT_BASELINE){
 const Module=require('node:module'),fs=require('node:fs'),path=require('node:path');
 const filename=path.join(__dirname,'folder-sync-document.cjs.baseline'),baseline=new Module(filename,module);
 baseline.filename=filename;baseline.paths=Module._nodeModulePaths(__dirname);
 baseline._compile(fs.readFileSync(process.env.AGLIT_SYNC_DOCUMENT_BASELINE,'utf8'),filename);
 test('committed baseline reproduces the identical-register phantom conflict',()=>{
  const bytes=Buffer.from('same baseline bytes'),entry=manifest(bytes);
  const doc=concurrent(entry,entry,bytes,bytes,baseline.exports.FolderDocument);
  assert.equal(doc.entries()[0].versions.length,2);
 });
}
