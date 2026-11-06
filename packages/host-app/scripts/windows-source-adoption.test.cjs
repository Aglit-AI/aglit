'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const helper=require('./windows-source-adoption.cjs');
function fixture(t){
 const temp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'source-adoption-')));t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
 const old=path.join(temp,'old'),host=path.join(temp,'visible'),oldWork=path.join(old,'.dev/windows-store-development'),work=path.join(host,'.dev/windows-store-development');
 for(const dir of [oldWork,work,path.join(old,'.dev/profiles/customer-windows-openvmm-v1')])fs.mkdirSync(dir,{recursive:true});
 fs.writeFileSync(path.join(old,'.dev/windows-source-storage-encoding.cjs'),'exports.needsLegacyEncodingMigration=()=>false');
 const owner={sid:'S-1-5-21-1-2-3-1000',hostBinding:'customer-windows:'+'a'.repeat(64)},base='AglitLabs.AglitAI',name=base+'.Dev.'+crypto.createHash('sha256').update(old).digest('hex').slice(0,8);
 const identity={kind:helper.kind,name,publisher:'CN=Aglit Source Development',familyName:name+'_kg17m22qqw42j',...owner};
 const receipt={kind:'aglit-windows-store-source-registration-v1',development:true,name,familyName:identity.familyName,layout:path.join(oldWork,'registered-'+'b'.repeat(20)),fullName:name+'_1.1.1.1_x64__kg17m22qqw42j'};
 fs.writeFileSync(path.join(oldWork,'registration.json'),JSON.stringify(receipt));
 const current=path.join(old,'.dev/profiles/customer-windows-openvmm-v1/current.json');fs.writeFileSync(current,JSON.stringify({kind:'customer-windows-guest-v1',...owner,vmId:'original-vm'}));
 const calls=[],custody={admitWindowsDirectory:(p,privacy)=>{calls.push([p,privacy]);assert(fs.statSync(p).isDirectory());},heldBytes:f=>fs.readFileSync(f),heldPrivateWindowsBytes:f=>fs.readFileSync(f),writePrivateWindowsFile:(f,b)=>fs.writeFileSync(f,b,{flag:'wx'})};
 const powershell=(script,input)=>JSON.stringify(input.name?{layout:receipt.layout,fullName:receipt.fullName}:owner);
 const options={host,base,adoptFrom:old,custody,powershell};return {options,owner,identity,receipt,current,work,old,calls};
}
test('adopts same identity and renames original profile bytes, never copies or creates a VM',t=>{
 const f=fixture(t),selected=helper.selectIdentity(f.options);assert.deepEqual(selected.identity,f.identity);
 helper.storeIdentity(selected,f.options.custody);helper.moveProfiles(selected,f.options.custody);
 assert(!fs.existsSync(selected.adoption.sourceProfiles));assert(fs.existsSync(selected.adoption.profiles));
 assert.equal(JSON.parse(fs.readFileSync(path.join(selected.adoption.profiles,'customer-windows-openvmm-v1/current.json'))).vmId,'original-vm');
 const future=helper.selectIdentity({...f.options,adoptFrom:undefined});assert.deepEqual(future.identity,f.identity);
});
test('rejects even empty existing profile destination before any persistent write',t=>{
 const f=fixture(t);fs.mkdirSync(path.join(f.options.host,'.dev/profiles'));assert.throws(()=>helper.selectIdentity(f.options));assert(!fs.existsSync(path.join(f.work,'source-identity.json')));assert(fs.existsSync(f.current));
});
test('rejects foreign original machine record without changing source',t=>{
 const f=fixture(t);const v=JSON.parse(fs.readFileSync(f.current));v.hostBinding='customer-windows:'+'c'.repeat(64);fs.writeFileSync(f.current,JSON.stringify(v));assert.throws(()=>helper.selectIdentity(f.options));assert(fs.existsSync(f.current));assert(!fs.existsSync(path.join(f.work,'source-identity.json')));
});
test('persistent identity cannot be replaced by arbitrary family or owner',t=>{
 const f=fixture(t);assert.throws(()=>helper.validateIdentity({...f.identity,familyName:'unrelated'},f.options.base));assert.throws(()=>helper.assertOwner(f.identity,{...f.owner,sid:'S-1-5-18'}));
});
test('profile rename refuses a destination created after admission',t=>{
 const f=fixture(t),selected=helper.selectIdentity(f.options);fs.mkdirSync(selected.adoption.profiles);assert.throws(()=>helper.moveProfiles(selected,f.options.custody));assert(fs.existsSync(f.current));
});
test('completed package update with pending profile rename is recoverable',t=>{
 const f=fixture(t);helper.storeIdentity({identity:f.identity,file:path.join(f.work,'source-identity.json')},f.options.custody);
 const updated={...f.receipt,layout:path.join(f.work,'registered-'+'d'.repeat(20)),fullName:'updated-full-name'};fs.writeFileSync(path.join(f.work,'registration.json'),JSON.stringify(updated));
 let input;const powershell=(s,r)=>{if(r.name){input=r;return JSON.stringify({layout:updated.layout,fullName:updated.fullName});}return JSON.stringify(f.owner);};
 const selected=helper.selectIdentity({...f.options,powershell});assert.deepEqual(input.resumed,{layout:updated.layout,fullName:updated.fullName});assert.equal(selected.adoption.layout,updated.layout);
});

test('private pre-registration intent admits recovery without a completion receipt',t=>{
 const f=fixture(t),selected=helper.selectIdentity(f.options),target=path.join(f.work,'registered-'+'e'.repeat(20));
 helper.stageAdoption(selected,target,f.options.custody);assert(!fs.existsSync(path.join(f.work,'registration.json')));
 let input;const powershell=(s,r)=>{if(r.name){input=r;return JSON.stringify({layout:target,fullName:'updated'});}return JSON.stringify(f.owner);};
 helper.selectIdentity({...f.options,powershell});assert.deepEqual(input.resumed,{layout:target});assert(fs.existsSync(f.current));
});
test('legacy encoded profiles fail before identity or registration changes',t=>{
 const f=fixture(t),module=path.join(f.old,'.dev/windows-source-storage-encoding.cjs');fs.writeFileSync(module,'exports.needsLegacyEncodingMigration=()=>true');
 assert.throws(()=>helper.selectIdentity(f.options));assert(!fs.existsSync(path.join(f.work,'source-identity.json')));assert(fs.existsSync(f.current));
});

test('ordinary startup fails closed while profile relocation is pending',t=>{
 const f=fixture(t),selected=helper.selectIdentity(f.options),target=path.join(f.work,'registered-'+'f'.repeat(20));helper.stageAdoption(selected,target,f.options.custody);
 assert.throws(()=>helper.selectIdentity({...f.options,adoptFrom:undefined}));assert(fs.existsSync(f.current));
 helper.moveProfiles(selected,f.options.custody);assert.deepEqual(helper.selectIdentity({...f.options,adoptFrom:undefined}).identity,f.identity);
});
