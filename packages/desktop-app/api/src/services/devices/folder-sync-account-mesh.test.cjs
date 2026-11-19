'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),syncFs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm');
const {transformSync}=require('esbuild');
const {FolderSyncCore}=require('./folder-sync-core.cjs');
const moduleValue={exports:{}};
vm.runInNewContext(transformSync(syncFs.readFileSync(path.join(__dirname,'account-folder-sync.ts'),'utf8'),{loader:'ts',format:'cjs'}).code,
  {module:moduleValue,exports:moduleValue.exports,Buffer,AbortSignal,require:()=>({})});
const {AccountFolderSync}=moduleValue.exports;
test('full-size blocks fit the private channel alongside a sync message and requested digests',async()=>{
  const engine=new FolderSyncCore({profile:'frame-test',authorize:async()=>{}});
  const digests=Array.from({length:256},(_,index)=>index.toString(16).padStart(64,'0'));
  const block=Buffer.alloc(64*1024).toString('base64');
  engine.wireBlock=async hash=>({hash,encoding:'raw',data:block});
  const blocks=await engine.wireBlocks({},digests);
  assert.ok(blocks.length>1&&blocks.length<digests.length);
  const response={data:Buffer.alloc(128*1024).toString('base64'),complete:false,idle:false,want_blocks:digests,blocks};
  assert.ok(Buffer.byteLength(JSON.stringify(response))<=512*1024);
});
test('an account replica discovers and edits another replica while the original is offline',async t=>{
  const dir=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'aglit-account-mesh-')));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const group='11111111-1111-4111-a111-111111111111',pin='a'.repeat(64);
  const ids=['original','agle','miki'],engines=new Map(),scopes=new Map();
  const endpoint=device_id=>({device_id,employee_id:device_id,folder_id:'folder',identity_fingerprint:pin});
  let offline=false,requests=0;
  const registry={groups:[{id:group,source:endpoint('original')}],teams:[],
    devices:ids.map(device_id=>({device_id,identity_fingerprint:pin}))};
  for(const id of ids){
    const scope={employeeId:id,deviceId:id,ownerId:'owner'};scopes.set(id,scope);
    const account=new AccountFolderSync({}, {},async()=>scope);
    account.admission=async()=>({registry});
    const engine=new FolderSyncCore({profile:id,root:path.join(dir,id),authorize:async()=>{},
      connection:async()=>endpoint(id),selectPeers:(record,peers)=>account.peers(record,peers),
      request:async(record,operation,input)=>{
        assert.ok(++requests<300,'mesh transfer converges');
        const peer=record.folder.source.device_id;
        if(offline&&peer==='original')throw Error('Original computer unavailable');
        return engines.get(peer).exchange(scopes.get(peer),{...input,folder_id:'folder'});
      }});
    engines.set(id,engine);
    const folder={id:'folder',name:'Project',enabled:true,excludes:[],account_group_id:group};
    if(id==='original'){
      const source=path.join(dir,'source');await fs.mkdir(source);
      await fs.writeFile(path.join(source,'shared.txt'),'original snapshot');
      await engine.configure(scope,[{...folder,role:'share',path:source}]);
    }else await engine.configure(scope,[{...folder,role:'follow',source:endpoint('original')}]);
  }
  const run=id=>engines.get(id).run(scopes.get(id),'folder');
  const file=id=>path.join(engines.get(id).locations(id,'folder').source,'shared.txt');
  offline=true;await run('miki');
  const unseeded=JSON.parse(await fs.readFile(engines.get('miki').locations('miki','folder').receipt,'utf8'));
  assert.equal(unseeded.initializing,true,'empty newcomers cannot certify an initial snapshot');
  await assert.rejects(fs.access(file('miki')),{code:'ENOENT'});
  offline=false;
  await run('agle');assert.equal(await fs.readFile(file('agle'),'utf8'),'original snapshot');
  offline=true;
  await run('miki');
  assert.equal(await fs.readFile(file('miki'),'utf8'),'original snapshot','new replica bootstraps from the existing replica');
  await fs.writeFile(file('miki'),'edited on miki');await run('miki');await run('agle');
  assert.equal(await fs.readFile(file('agle'),'utf8'),'edited on miki');
  await fs.writeFile(file('agle'),'edited on agle');await run('agle');await run('miki');
  assert.equal(await fs.readFile(file('miki'),'utf8'),'edited on agle');
  await fs.unlink(file('miki'));await run('miki');await run('agle');
  await assert.rejects(fs.access(file('agle')),{code:'ENOENT'});
  await run('agle');await run('miki');await run('agle');
  const settled=JSON.parse(await fs.readFile(engines.get('agle').locations('agle','folder').receipt,'utf8'));
  assert.ok(settled.retry_at>Date.now(),'an offline original cannot create a tight retry loop');
});

test('outbound setup reserves capacity before writing its receipt',async()=>{
  const engine=new FolderSyncCore({profile:'capacity',authorize:async()=>{},now:()=>120001});
  const scope={ownerId:'owner',employeeId:'employee',deviceId:'source'};
  const peer={device_id:'peer',employee_id:'peer',folder_id:'folder',identity_fingerprint:'a'.repeat(64)};
  const record=id=>({scope,employeeId:scope.employeeId,folder:{id,source:peer}});
  for(let i=0;i<3;i++)engine.outbound.set(String(i),{expires:600001});
  let releaseSetup;const setup=new Promise(resolve=>{releaseSetup=resolve;});
  engine.locked=async()=>{
    await setup;
    throw Error('fixture setup stopped');
  };

  const first=engine.synchronize(record('first'),peer);
  const second=engine.synchronize(record('second'),peer);
  const settled=Promise.allSettled([first,second]);
  releaseSetup();
  const [accepted,rejected]=await settled;
  assert.equal(accepted.reason?.message,'fixture setup stopped');
  assert.equal(rejected.reason?.message,'Four partial peer transfers are already active');
  assert.equal(engine.openingOutbound,0);
});

test('a new transfer reclaims the oldest stalled paused slot only',async()=>{
  const engine=new FolderSyncCore({profile:'paused',authorize:async()=>{},now:()=>120005});
  const scope={ownerId:'owner',employeeId:'employee',deviceId:'source'};
  const peer={device_id:'peer',employee_id:'peer',folder_id:'folder',identity_fingerprint:'a'.repeat(64)};
  const record={scope,employeeId:scope.employeeId,folder:{id:'new',source:peer}};
  engine.outbound.set('active',{expires:600000});
  engine.outbound.set('recently-paused',{pausedAt:120000,expires:720000});
  engine.outbound.set('paused-earlier',{pausedAt:4,expires:600004});
  engine.outbound.set('oldest-paused',{pausedAt:1,expires:600001});
  engine.locked=async()=>{throw Error('fixture setup stopped');};
  await assert.rejects(engine.synchronize(record,peer),/fixture setup stopped/);
  assert.deepEqual([...engine.outbound.keys()],['active','recently-paused','paused-earlier']);
  assert.equal(engine.openingOutbound,0);
});
