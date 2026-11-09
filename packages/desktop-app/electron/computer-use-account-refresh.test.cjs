const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs'),os=require('node:os'),path=require('node:path');const {rotateComputerUseAccountCredential:rotate}=require('./computer-use-account-file.cjs');
test('native refresh preserves private custody and refuses a replaced original credential',{skip:process.platform==='win32'},async()=>{
 const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'grok-custody-')));fs.chmodSync(home,0o700);const file=path.join(home,'auth.json');const old=Buffer.from('{"fixture":"old"}'),next=Buffer.from('{"fixture":"next"}');
 try{fs.writeFileSync(file,old,{mode:0o600});await rotate(home,old,next);assert.ok(fs.readFileSync(file).equals(next));assert.equal(fs.statSync(file).mode&0o777,0o600);await assert.rejects(rotate(home,old,Buffer.from('{}')));assert.ok(fs.readFileSync(file).equals(next));assert.equal(fs.readdirSync(home).length,1);}
 finally{fs.rmSync(home,{recursive:true,force:true});}
});
