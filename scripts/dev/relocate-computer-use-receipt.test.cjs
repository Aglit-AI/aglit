'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {relocateReceipt}=require('./relocate-computer-use-receipt.cjs');
function fixture(t){
 const temp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'receipt-relocation-')));t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
 const legacy=path.join(temp,'legacy'),visible=path.join(temp,'visible'),sourceRoot=path.join(visible,'employee','folder','source'),root=path.join(temp,'Aglit Computer Use'),profile=path.join(root,'profile'),executable=path.join(temp,'electron');
 for(const dir of [sourceRoot,profile])fs.mkdirSync(dir,{recursive:true,mode:0o700});fs.writeFileSync(executable,'original Electron');
 fs.writeFileSync(legacy,JSON.stringify({kind:'aglit-folder-sync-moved-v1',target:visible}),{mode:0o600});
 const from=path.join(legacy,'employee','folder','source'),previous={kind:'aglit-computer-use-development-v1',root,profile,sourceRoot:from,executable,ports:[57317,57318,57319,57320,57321],sha256:crypto.createHash('sha256').update(fs.readFileSync(executable)).digest('hex')},receipt={...previous,sourceRoot},file=path.join(root,'installation.json');fs.writeFileSync(file,JSON.stringify(previous),{mode:0o600});
 return {file,previous,receipt,from,legacy};
}
test('explicit source relocation preserves original receipt bytes, profile inode and executable',t=>{
 const f=fixture(t),before=fs.readFileSync(f.file),profile=fs.statSync(f.receipt.profile);const r=relocateReceipt(f);
 assert.deepEqual(fs.readFileSync(r.backup),before);assert.equal(fs.statSync(f.receipt.profile).ino,profile.ino);assert.deepEqual(JSON.parse(fs.readFileSync(f.file)),f.receipt);
});
for(const key of ['root','profile','executable','sha256','ports'])test('rejects changed original '+key+' before receipt replacement',t=>{
 const f=fixture(t),before=fs.readFileSync(f.file);f.receipt[key]=key==='ports'?[60000]:f.receipt[key]+'changed';assert.throws(()=>relocateReceipt(f));assert.deepEqual(fs.readFileSync(f.file),before);
});
test('requires original legacy storage marker and exact old source',t=>{
 const f=fixture(t),before=fs.readFileSync(f.file);fs.unlinkSync(f.legacy);assert.throws(()=>relocateReceipt(f));assert.deepEqual(fs.readFileSync(f.file),before);
});
test('rejects a visible destination outside original moved storage',t=>{
 const f=fixture(t),before=fs.readFileSync(f.file);f.receipt.sourceRoot=path.dirname(f.receipt.root);assert.throws(()=>relocateReceipt(f));assert.deepEqual(fs.readFileSync(f.file),before);
});

test('nonsecret legacy marker may be readable while receipt remains private',t=>{
 const f=fixture(t);fs.chmodSync(f.legacy,0o644);const result=relocateReceipt(f);assert.equal(result.profilePreserved,true);
});
