'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {closedReaderActorsAbsent,inspectUses}=require('./package-output-use.cjs');
const lifecycle=require('./package-output-lifecycle.cjs');
const mac={skip:process.platform!=='darwin'};
const owner=()=>({pid:999999,ppid:1,pgid:999999,uid:process.getuid(),startSeconds:'1000000',startMicroseconds:'0'});
test('closed v2 scope can use fresh native actor absence without relabeling its source',mac,()=>assert.equal(closedReaderActorsAbsent({version:2,owner:owner()},true,[{pid:1,pgid:0}]),true));
test('an active original PID or reused PID protects the scope',mac,()=>assert.equal(closedReaderActorsAbsent({version:2,owner:owner()},true,[{pid:999999,pgid:3}]),false));
test('any member of the recorded process group protects the scope',mac,()=>assert.equal(closedReaderActorsAbsent({version:2,owner:owner()},true,[{pid:3,pgid:999999}]),false));
test('missing close, legacy contract and incomplete native inventory remain protected',mac,()=>{
 const v={version:2,owner:owner()};assert.equal(closedReaderActorsAbsent(v,false,[{pid:1,pgid:0}]),false);assert.equal(closedReaderActorsAbsent({...v,version:1},true,[{pid:1,pgid:0}]),false);assert.equal(closedReaderActorsAbsent(v,true,[]),false);assert.equal(closedReaderActorsAbsent(v,true,[{pid:1}]),false);
});
function fixture(actor=owner()){
 const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'aglit-reader-retention-'));
 const id='00000000-0000-4000-8000-000000000001',useId='00000000-0000-4000-8000-000000000002';
 const write=(p,v)=>fs.writeFileSync(p,JSON.stringify(v)+'\n',{mode:0o600});const hash=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
 const operation={id,allocationSha256:'a'.repeat(64)};write(path.join(root,'original-operation.json'),operation);
 const directory=path.join(root,'reader-uses',useId);fs.mkdirSync(directory,{recursive:true,mode:0o700});
 const value={kind:'aglit-normal-package-reader-use-v2',version:2,id:useId,operationId:id,allocationSha256:operation.allocationSha256,originalOperationSha256:hash(path.join(root,'original-operation.json')),consumer:'github-existing-publication-input',consumerSourceSha256:'b'.repeat(64),inputPaths:['/unselected-fixture/artifacts/app.zip'],owner:actor,createdAt:'2026-11-08T00:00:00.000Z',readerSourceRoot:'/unselected-fixture/source',readerSource:null,readerSourceQualified:false,readerHelperSha256:'c'.repeat(64)};
 write(path.join(directory,'use.json'),value);
 const terminal={kind:'aglit-normal-package-reader-terminal-v2',version:2,id:useId,operationId:id,useSha256:hash(path.join(directory,'use.json')),owner:actor,inputScopeClosed:true,nativeDescendantClosureVerified:false,completedAt:'2026-11-08T00:00:01.000Z'};
 return {root,directory,value,terminal,write,close(){fs.rmSync(root,{recursive:true,force:true});}};
}
test('actual inspector recovers only a hash-bound closed fixture and preserves its source claim',mac,()=>{
 const f=fixture();try{f.write(path.join(f.directory,'terminal.json'),f.terminal);const before=fs.readFileSync(path.join(f.directory,'use.json'));const r=inspectUses(f.root);assert.equal(r.complete,true);assert.equal(r.active.length,0);assert.ok(r.controls.some(c=>c.nativeClosedInputScope?.ownerAbsent===true&&c.historicalSourceQualification===false));assert.deepEqual(fs.readFileSync(path.join(f.directory,'use.json')),before);}finally{f.close();}
});
test('missing terminal stays active even after its native owner is absent',mac,()=>{
 const f=fixture();try{const r=inspectUses(f.root);assert.equal(r.active.length,1);assert.equal(r.controls.some(c=>c.nativeClosedInputScope),false);}finally{f.close();}
});
test('a closed fixture owned by this live process remains unknown',mac,()=>{
 const f=fixture(lifecycle.occurrence(process.pid));try{f.write(path.join(f.directory,'terminal.json'),f.terminal);const r=inspectUses(f.root);assert.equal(r.complete,false);assert.equal(r.unknownReaders[0].reason,'reader-source-version-unqualified');}finally{f.close();}
});
test('tampered terminal is refused before native actor recovery',mac,()=>{
 const f=fixture();try{f.write(path.join(f.directory,'terminal.json'),{...f.terminal,useSha256:'d'.repeat(64)});assert.throws(()=>inspectUses(f.root),/Unknown package reader close/);}finally{f.close();}
});
