import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require=createRequire(import.meta.url),root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const tooling=path.join(root,'.dev/tooling/node_modules');
const resolve=name=>require.resolve(name,{paths:[root,tooling]});
const temporary=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'aglit-vendor-recovery-test-')));
after(()=>fs.rmSync(temporary,{recursive:true,force:true}));
const output=path.join(temporary,'consumer.cjs');
require(resolve('esbuild')).buildSync({entryPoints:[path.join(root,'electron/customer-mac-vendor-consumer.ts')],outfile:output,bundle:true,platform:'node',format:'cjs',nodePaths:[tooling],
 alias:{'@aglit-ai/types':path.resolve(root,'../types/src/provider-types.ts')},external:[resolve('electron')]});
// Electron's Node entry exports its binary path; native methods must never be
// reached by these refusal cases. Positive recovery is exercised in real local dev.
const {CustomerMacVendorConsumer}=require(output);
function fixture(record){
 const profile=fs.mkdtempSync(path.join(temporary,'profile-'));
 const consumer=new CustomerMacVendorConsumer({profile,resources:profile,signal:new AbortController().signal,
  storage:{get:async()=>undefined,put:async()=>assert.fail('Existing setup must not be overwritten')},
  owner:async()=>assert.fail('Refusal must precede native mutation'),assertPublisher:async()=>assert.fail('Refusal must precede native mutation'),
  tart:async()=>assert.fail('Existing VM must not be created again'),progress:()=>assert.fail('Existing VM must not be created again')});
 consumer.current=async()=>record;
 return{consumer,profile};
}
test('retry refuses an already enrolled VM',async()=>{
 const {consumer}=fixture({state:'enrolled'});
 await assert.rejects(consumer.create(),/existing mini computer is preserved/);
 await consumer.dispose();
});
test('retry refuses a VM whose native setup already began',async()=>{
 const {consumer}=fixture({state:'interrupted',configurationSha256:'a'.repeat(64)});
 await assert.rejects(consumer.create(),/existing mini computer is preserved/);
 await consumer.dispose();
});
test('an interrupted download cannot replace a VM directory created before its checkpoint',async()=>{
 const restoreId='8a7a00a9-8c99-41d7-a3f3-993db302670e',vmId='aglit-'+restoreId;
 const {consumer,profile}=fixture({state:'interrupted',restoreId,vmId});
 const directory=path.join(profile,'customer-mac-vendor-v1',restoreId,'tart/vms',vmId);
 fs.mkdirSync(directory,{recursive:true});const marker=path.join(directory,'existing-work');fs.writeFileSync(marker,'preserve me');
 await assert.rejects(consumer.create(),/existing mini computer is preserved/);
 assert.equal(fs.readFileSync(marker,'utf8'),'preserve me');
 await consumer.dispose();
});

test('retry never replays bootstrap after an enrollment checkpoint exists',async()=>{
 const {consumer}=fixture({state:'interrupted',configurationSha256:'a'.repeat(64),plistSha256:'b'.repeat(64),knownHostsSha256:'c'.repeat(64),bootstrapStarted:true});
 await assert.rejects(consumer.create(),/existing mini computer is preserved/);
 await consumer.dispose();
});

test('cancel also stops engine preparation before a VM record exists',async()=>{
 const {consumer}=fixture(undefined);consumer.busy=true;
 consumer.stopOriginal=async()=>assert.fail('No VM exists to stop');
 assert.equal(await consumer.cancelOwnedSetup(),true);
 assert.equal(consumer.signal.aborted,true);
 consumer.busy=false;await consumer.dispose();
});

test('native process failure exposes only a fixed command category and status',async()=>{
 const {consumer}=fixture(undefined);
 await assert.rejects(consumer.command('/usr/bin/false',[]),error=>{
  assert.equal(error.message,'Mini computer setup command could not finish');
  assert.deepEqual(error.cause,{command:'native',status:1,transportFailed:false});return true;
 });
 await consumer.dispose();
});
