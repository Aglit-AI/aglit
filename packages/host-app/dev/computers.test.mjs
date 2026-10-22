import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {stripTypeScriptTypes} from 'node:module';
const load=async file=>import('data:text/javascript;base64,'+Buffer.from(stripTypeScriptTypes(fs.readFileSync(new URL(file,import.meta.url),'utf8'))).toString('base64'));
const {createCustomerHostComputers:create}=await load('../electron/customer-host-computers.ts');
const {requestCustomerNewHire:hire}=await load('../../host-setup-shared/src/contracts/customer-new-hire.ts');
const {parseCustomerHostComputersRequest:parse}=await load('../../host-setup-shared/src/contracts/customer-host-computers.ts');
const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'aglit-computers-')));
after(()=>fs.rmSync(root,{recursive:true,force:true}));
function fixture(){
 const profile=fs.mkdtempSync(path.join(root,'profile-')), records=new Map(),opened=[];
 let selected;
 const context=(name)=>({name,stops:0,closed:0,shown:0,
  async describe(){return{name,controls:{state:'running',canStart:false,canStop:true,canRestart:true}};},
  async show(){this.shown++;},async shutdown(){this.stops++;},async dispose(){this.closed++;}});
 const original=context('Original');
 const deps={profile,original,storage:{async get(ns,key){return records.get(ns+':'+key);},async put(ns,key,value){records.set(ns+':'+key,structuredClone(value));}},
  async assertOwner(){},async open(profile){const next=context(profile);opened.push(next);return next;},selected(value){selected=value;}};
 return{manager:create(deps),deps,profile,original,opened,records,get selected(){return selected;}};
}
test('New Hire allocates private separate profiles and selection/shutdown preserve existing work',async()=>{
 const f=fixture();fs.writeFileSync(path.join(f.profile,'original-work'),'running');
 await f.manager.create();const first=f.selected;await f.manager.create();const second=f.selected;
 assert.notEqual(first,second);assert.notEqual(first.name,second.name);
 assert.equal(fs.statSync(first.name).mode&0o777,0o700);
 assert.equal(fs.readFileSync(path.join(f.profile,'original-work'),'utf8'),'running');
 const options=await f.manager.list();assert.equal(options.length,3);
 await f.manager.select(options[1].id);assert.equal(f.selected,first);
 assert.equal(f.opened.length,2);assert.equal(f.original.stops,0);assert.equal(second.stops,0);
 await f.manager.shutdown(options[1].id);assert.equal(first.stops,1);assert.equal(f.original.stops,0);assert.equal(second.stops,0);
});
test('cold catalog reopening reuses existing profiles and rejects unknown computers',async()=>{
 const f=fixture();await f.manager.create();const before=await f.manager.list();
 const reopened=create(f.deps);assert.deepEqual((await reopened.list()).map(x=>x.id),before.map(x=>x.id));
 await assert.rejects(reopened.select('foreign'),/Original native computer/);
 assert.equal(f.original.stops,0);
});
test('catalog profile aliases cannot be opened',async()=>{
 const f=fixture();await f.manager.create();const option=(await f.manager.list())[1];
 const directory=path.join(f.profile,'computers',option.id);fs.rmdirSync(directory);fs.symlinkSync(root,directory);
 const reopened=create(f.deps);await assert.rejects(reopened.select(option.id),/private computer profile/);
});
test('desktop New Hire invokes only local creation; failure never emails',async()=>{
 let local=0,cloud=0;const requestCloud=async()=>{cloud++;};
 assert.equal(await hire({desktop:true,host:{create:async()=>{local++;}},email:'',requestCloud}),'local');
 await assert.rejects(hire({desktop:true,host:{create:async()=>{throw Error('VM failed');}},email:'a@example.com',requestCloud}),/VM failed/);
 await assert.rejects(hire({desktop:true,email:'a@example.com',requestCloud}),/Aglit Host/);
 assert.equal(local,1);assert.equal(cloud,0);
});
test('web New Hire invokes only the cloud email request and propagates delivery failure',async()=>{
 let local=0,email;
 assert.equal(await hire({desktop:false,host:{create:async()=>{local++;}},email:' User@Example.com ',requestCloud:async value=>{email=value;}}),'cloud');
 assert.equal(email,'user@example.com');assert.equal(local,0);
 await assert.rejects(hire({desktop:false,email:'user@example.com',requestCloud:async()=>{throw Error('Email failed');}}),/Email failed/);
});
test('computer IPC rejects caller paths, commands and extra fields',()=>{
 assert.deepEqual(parse({action:'create'}),{action:'create'});
 for(const input of [{action:'create',profile:'/tmp/x'},{action:'select',computerId:'../original'},{action:'shutdown',computerId:'original',command:'halt'}])assert.throws(()=>parse(input),/Closed computer action/);
});
