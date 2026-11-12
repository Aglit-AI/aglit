const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createLifecycle}=require('./mobile-preparation-lifecycle.cjs');
function fixture(t,more={}){const pipeline=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'mobile-preparation-')));t.after(()=>fs.rmSync(pipeline,{recursive:true,force:true}));return {pipeline,life:createLifecycle({pipelineRoot:pipeline,nativeInventory:()=>true,isPinned:()=>false,...more})};}
function writeStagingSource(output) {
  fs.mkdirSync(path.join(output, 'source/node_modules'), { recursive: true });
  fs.writeFileSync(path.join(output, 'source/app.js'), 'frozen source');
  fs.writeFileSync(path.join(output, 'source/node_modules/dependency.js'), 'disposable dependency');
  fs.writeFileSync(path.join(output, 'staging.env'), '', { mode: 0o600 });
  fs.writeFileSync(path.join(output, 'staging-client.json'), JSON.stringify({
    kind: 'aglit-isolated-staging-client-v1',
    platform: 'ios',
    bundleId: 'ai.aglit.mobile.staging',
    javascriptSource: 'frozen-commit',
    sourceCommit: 'a'.repeat(40),
    build: '435',
  }), { mode: 0o600 });
}
async function prepare(f, name) {
  const output = path.join(f.pipeline, name);
  await f.life.withPreparation(output, 'staging-ios', async () => writeStagingSource(output));
  return output;
}
test('successful replacements retain only current and rollback, retiring source and dependencies together',async t=>{const f=fixture(t),outputs=[];for(let i=0;i<5;i++){const output=await prepare(f,'output'+i);fs.writeFileSync(path.join(output,'staging-build.json'),'{}');f.life.complete(output);outputs.push(output);}assert.deepEqual(outputs.map(p=>fs.existsSync(p)),[false,false,false,true,true]);assert.ok(fs.existsSync(path.join(f.pipeline,'cache/mobile-preparations/staging-ios')));});
test('three unresolved preparations refuse another allocation',async t=>{const f=fixture(t);for(let i=0;i<3;i++)await prepare(f,'pending'+i);await assert.rejects(prepare(f,'fourth'),/pool is full/);assert.equal(fs.existsSync(path.join(f.pipeline,'fourth')),false);});
test('a closed consumer failure can preserve its evidence without blocking the next build', async t => {
  const f = fixture(t);
  const parent = path.join(f.pipeline, 'mobile-staging-ios');
  fs.mkdirSync(parent);
  const output = path.join(parent, 'failed');
  const { execFileSync } = require('node:child_process');
  const result = execFileSync(process.execPath, ['-e', `
    const fs = require('node:fs'), path = require('node:path');
    const [pipelineRoot, output] = process.argv.slice(1);
    const { createLifecycle } = require(${JSON.stringify(require.resolve('./mobile-preparation-lifecycle.cjs'))});
    const life = createLifecycle({ pipelineRoot, nativeInventory: () => true, isPinned: () => false });
    life.withPreparation(output, 'staging-ios', async () => (${writeStagingSource})(output))
      .then(() => console.log(JSON.stringify(life.failConsumer(output, 'staging-ios'))));
  `, f.pipeline, output], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(result), { consumerFailureRecorded: true });
  await prepare(f, 'current');
  await prepare(f, 'rollback');
  await prepare(f, 'newest');
  assert.equal(fs.readFileSync(path.join(output, 'source/app.js'), 'utf8'), 'frozen source');
});
test('a sealed legacy iOS export releases its slot and trims dependencies only after verifying the closed artifact', {skip: process.platform !== 'darwin'}, async t => {
  let active = false;
  const f = fixture(t, {nativeInventory: () => !active});
  const parent = path.join(f.pipeline, 'mobile-staging-ios');
  fs.mkdirSync(parent);
  const output = path.join(parent, 'older');
  const { execFileSync } = require('node:child_process');
  execFileSync(process.execPath, ['-e', `
    const fs = require('node:fs'), path = require('node:path');
    const [pipelineRoot, output] = process.argv.slice(1);
    const { createLifecycle } = require(${JSON.stringify(require.resolve('./mobile-preparation-lifecycle.cjs'))});
    const life = createLifecycle({ pipelineRoot });
    life.withPreparation(output, 'staging-ios', async () => (${writeStagingSource})(output));
  `, f.pipeline, output]);
  const ipa = path.join(output, 'export-recovery/AglitAI.ipa');
  fs.mkdirSync(path.dirname(ipa));
  fs.writeFileSync(ipa, 'test artifact', { mode: 0o600 });
  const file = path.join(output, 'staging-build.json');
  const journal = path.join(output, 'pipeline-upload.json');
  fs.writeFileSync(journal, 'original upload journal', { mode: 0o600 });
  const receipt = {
    kind: 'aglit-staging-ios-build-v1', bundleId: 'ai.aglit.mobile.staging',
    build: '435', sourceCommit: 'b'.repeat(40), internalOnly: true, ipa, sha256: 'c'.repeat(64),
  };
  fs.writeFileSync(file, JSON.stringify(receipt), { mode: 0o600 });
  await prepare(f, 'current');
  await prepare(f, 'rollback');
  await assert.rejects(prepare(f, 'newest'), /pool is full/);
  fs.writeFileSync(file, JSON.stringify({ ...receipt, sourceCommit: 'a'.repeat(40) }));
  await prepare(f, 'newest');
  const dependency = path.join(output, 'source/node_modules/dependency.js');
  assert.ok(fs.existsSync(dependency));
  const sha256 = require('node:crypto').createHash('sha256').update('test artifact').digest('hex');
  fs.writeFileSync(file, JSON.stringify({ ...receipt, sourceCommit: 'a'.repeat(40), sha256 }));
  active = true;
  f.life.retire('staging-ios');
  assert.ok(fs.existsSync(dependency));
  active = false;
  f.life.retire('staging-ios');
  assert.equal(fs.existsSync(dependency), false);
  assert.equal(fs.readFileSync(ipa, 'utf8'), 'test artifact');
  assert.equal(fs.readFileSync(journal, 'utf8'), 'original upload journal');
  assert.equal(fs.readFileSync(path.join(output, 'source/app.js'), 'utf8'), 'frozen source');
});
test('a changed authored source prevents retirement and does not cause an unbounded fourth slot',async t=>{const f=fixture(t),old=await prepare(f,'old');f.life.complete(old);fs.writeFileSync(path.join(old,'source/app.js'),'new authored work');for(const name of ['current','next']){const p=await prepare(f,name);f.life.complete(p);}assert.ok(fs.existsSync(old));await assert.rejects(prepare(f,'fourth'),/pool is full/);assert.equal(fs.readFileSync(path.join(old,'source/app.js'),'utf8'),'new authored work');});
test('native and selected consumers protect old output instead of silently allocating another pool',async t=>{let protectedRoot;const f=fixture(t,{nativeInventory:p=>p!==protectedRoot}),old=await prepare(f,'old');protectedRoot=old;f.life.complete(old);for(const name of ['current','next']){const p=await prepare(f,name);f.life.complete(p);}assert.ok(fs.existsSync(old));await assert.rejects(prepare(f,'fourth'),/pool is full/);});
test('failed source preparation is retired after closure on the next normal preparation',async t=>{const f=fixture(t),failed=path.join(f.pipeline,'failed');await assert.rejects(f.life.withPreparation(failed,'staging-ios',async()=>{fs.mkdirSync(path.join(failed,'source'),{recursive:true});fs.writeFileSync(path.join(failed,'source/incomplete.js'),'partial');throw Error('extraction failed');}),/extraction failed/);await prepare(f,'retry');assert.equal(fs.existsSync(failed),false);});
test('source symlinks are inventoried and unlinked without following their external targets',async t=>{const f=fixture(t),external=path.join(f.pipeline,'authored');fs.mkdirSync(external);fs.writeFileSync(path.join(external,'keep.js'),'keep');const old=await prepare(f,'old');fs.symlinkSync(external,path.join(old,'source/external'));f.life.complete(old);for(const name of ['current','next']){const p=await prepare(f,name);f.life.complete(p);}assert.equal(fs.existsSync(old),false);assert.equal(fs.readFileSync(path.join(external,'keep.js'),'utf8'),'keep');});
test('unknown root additions preserve the original output',async t=>{const f=fixture(t),old=await prepare(f,'old');f.life.complete(old);fs.writeFileSync(path.join(old,'unexpected.txt'),'retain');for(const name of ['current','next']){const p=await prepare(f,name);f.life.complete(p);}assert.ok(fs.existsSync(path.join(old,'unexpected.txt')));});
test('legacy preparations are preserved and never adopted by name or age',t=>{const f=fixture(t),old=path.join(f.pipeline,'legacy');fs.mkdirSync(old);assert.deepEqual(f.life.complete(old),{legacyOutputPreserved:true});assert.ok(fs.existsSync(old));});

test('superseded Pipeline export retires only after TestFlight closes and keeps the original upload journal',t=>{
 const crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
 let busy=false;
 const f=fixture(t,{nativeInventory:()=>!busy});
 const parent=path.join(f.pipeline,'mobile-staging-ios');fs.mkdirSync(parent);
 const sha256=crypto.createHash('sha256').update('sealed staging artifact').digest('hex');
 function exportCandidate(){
  const run=crypto.randomUUID(),output=path.join(parent,`pipeline-${run}-${crypto.randomUUID()}`);
  execFileSync(process.execPath,['-e',`
  const fs=require('node:fs'),path=require('node:path');
  const [pipelineRoot,output,sha256]=process.argv.slice(1);
  const {createLifecycle}=require(${JSON.stringify(require.resolve('./mobile-preparation-lifecycle.cjs'))});
  const life=createLifecycle({pipelineRoot});
  life.withPreparation(output,'staging-ios',async()=>(${writeStagingSource})(output)).then(()=>{
   const ipa=path.join(output,'export/AglitAI.ipa');fs.mkdirSync(path.dirname(ipa));fs.writeFileSync(ipa,'sealed staging artifact');
   fs.writeFileSync(path.join(output,'staging-build.json'),JSON.stringify({kind:'aglit-staging-ios-build-v1',
    bundleId:'ai.aglit.mobile.staging',build:'435',sourceCommit:'a'.repeat(40),internalOnly:true,ipa,sha256}),{mode:0o600});
   life.complete(output);
  });
  `,f.pipeline,output,sha256]);
  return {output,journal:path.join(output,'pipeline-upload.json'),outcome:{phase:'internal-testflight-completed',run,source:'a'.repeat(40),sha256}};
 }
 const {output,journal,outcome}=exportCandidate();
 const writeJournal=(candidate,value=candidate.outcome)=>fs.writeFileSync(candidate.journal,JSON.stringify(value),{mode:0o600});
 const rollback=exportCandidate();writeJournal(rollback);
 const current=exportCandidate();
 assert.ok(fs.existsSync(output),'an export awaiting upload must stay available');
 for(const changed of [{phase:'upload-failed-or-uncertain'},{run:crypto.randomUUID()},{sha256:'f'.repeat(64)}]){
  fs.writeFileSync(journal,JSON.stringify({...outcome,...changed}),{mode:0o600});
  assert.deepEqual(f.life.retire('staging-ios'),[]);
 }
 const original=JSON.stringify(outcome,null,2)+'\n';
 fs.writeFileSync(journal,original);
 assert.deepEqual(f.life.retire('staging-ios'),[],'an export awaiting upload must not replace a verified rollback');
 writeJournal(current);
 busy=true;
 assert.deepEqual(f.life.retire('staging-ios'),[]);
 busy=false;
 fs.writeFileSync(path.join(output,'unexpected.txt'),'preserve new content');
 assert.deepEqual(f.life.retire('staging-ios'),[]);
 fs.unlinkSync(path.join(output,'unexpected.txt'));
 assert.deepEqual(f.life.retire('staging-ios'),[output]);
 const id=crypto.createHash('sha256').update(output).digest('hex');
 const record=JSON.parse(fs.readFileSync(path.join(f.pipeline,'cache/mobile-preparations/staging-ios',id+'.json')));
 assert.equal(record.status,'retired');
 assert.deepEqual(record.publicationJournal,{bytes:original,sha256:crypto.createHash('sha256').update(original).digest('hex')});
 assert.ok(fs.existsSync(rollback.output));
 assert.ok(fs.existsSync(current.output));

 const firstFailure=exportCandidate();
 writeJournal(firstFailure,{...firstFailure.outcome,phase:'upload-failed-or-uncertain'});
 const secondFailure=exportCandidate();
 writeJournal(secondFailure,{...secondFailure.outcome,phase:'upload-command-succeeded'});
 assert.deepEqual(f.life.retire('staging-ios'),[firstFailure.output]);
 assert.equal(fs.existsSync(firstFailure.output),false);
 const failureId=crypto.createHash('sha256').update(firstFailure.output).digest('hex');
 const failed=JSON.parse(fs.readFileSync(path.join(f.pipeline,'cache/mobile-preparations/staging-ios',failureId+'.json')));
 assert.equal(JSON.parse(failed.publicationJournal.bytes).phase,'upload-failed-or-uncertain');
 assert.ok(fs.existsSync(secondFailure.output));
 assert.ok(fs.existsSync(rollback.output));
 assert.ok(fs.existsSync(current.output));
});

test('concurrent registered preparations count before their directories appear',t=>{const f=fixture(t);for(let i=0;i<3;i++)f.life.begin(path.join(f.pipeline,'registered'+i),'staging-ios');assert.throws(()=>f.life.begin(path.join(f.pipeline,'fourth'),'staging-ios'),/pool is full/);});
test('a replaced nested installer payload protects the old preparation',async t=>{const f=fixture(t),old=await prepare(f,'old');fs.mkdirSync(path.join(old,'export'));fs.writeFileSync(path.join(old,'export/app.ipa'),'original');f.life.complete(old);fs.writeFileSync(path.join(old,'export/app.ipa'),'replacement payload');for(const name of ['current','next']){const p=await prepare(f,name);f.life.complete(p);}assert.ok(fs.existsSync(old));});
test('authored build directories remain part of source custody',async t=>{const f=fixture(t),old=await prepare(f,'old');fs.mkdirSync(path.join(old,'source/scripts/build'),{recursive:true});fs.writeFileSync(path.join(old,'source/scripts/build/task.js'),'authored');f.life.complete(old);fs.writeFileSync(path.join(old,'source/scripts/build/task.js'),'changed authored work');for(const name of ['current','next']){const p=await prepare(f,name);f.life.complete(p);}assert.ok(fs.existsSync(old));});
test('real native open-file inventory blocks retirement until the original handle closes',{skip:process.platform!=='darwin'},async t=>{const f=fixture(t,{nativeInventory:undefined}),old=await prepare(f,'native-old');f.life.complete(old);const fd=fs.openSync(path.join(old,'source/app.js'),'r');try{for(const name of ['native-current','native-next']){const p=await prepare(f,name);f.life.complete(p);}assert.ok(fs.existsSync(old));}finally{fs.closeSync(fd);}assert.deepEqual(f.life.retire('staging-ios'),[old]);assert.equal(fs.existsSync(old),false);});

test('a closed completed staging export remains available without consuming a preparation slot', async t => {
  const f = fixture(t);
  const parent = path.join(f.pipeline, 'mobile-staging-ios');
  fs.mkdirSync(parent);
  const output = path.join(parent, 'completed');
  const { execFileSync } = require('node:child_process');
  execFileSync(process.execPath, ['-e', `
    const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
    const [pipelineRoot, output] = process.argv.slice(1);
    const { createLifecycle } = require(${JSON.stringify(require.resolve('./mobile-preparation-lifecycle.cjs'))});
    const life = createLifecycle({ pipelineRoot });
    life.withPreparation(output, 'staging-ios', async () => (${writeStagingSource})(output)).then(() => {
      const ipa = path.join(output, 'export/AglitAI.ipa');
      fs.mkdirSync(path.dirname(ipa));
      fs.writeFileSync(ipa, 'sealed staging IPA');
      const sha256 = crypto.createHash('sha256').update('sealed staging IPA').digest('hex');
      fs.writeFileSync(path.join(output, 'staging-build.json'), JSON.stringify({
        kind: 'aglit-staging-ios-build-v1', bundleId: 'ai.aglit.mobile.staging', build: '435',
        sourceCommit: 'a'.repeat(40), internalOnly: true, ipa, sha256,
      }), { mode: 0o600 });
      life.complete(output);
    });
  `, f.pipeline, output]);
  const journal = path.join(output, 'pipeline-upload.json');
  fs.writeFileSync(journal, 'completed TestFlight upload', { mode: 0o600 });
  await prepare(f, 'pending-one');
  await prepare(f, 'pending-two');
  await prepare(f, 'pending-three');
  assert.equal(fs.readFileSync(journal, 'utf8'), 'completed TestFlight upload');
  assert.equal(fs.readFileSync(path.join(output, 'export/AglitAI.ipa'), 'utf8'), 'sealed staging IPA');
  await assert.rejects(prepare(f, 'pending-four'), /pool is full/);
});
