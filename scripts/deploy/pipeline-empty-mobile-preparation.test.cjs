'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {emptyMobilePreparation}=require('./pipeline-resource-recovery.cjs');
test('only empty private mobile output reservations can recover before recipe creation',()=>{
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'mobile-preparation-'))),native=path.join(root,'native');
 try{
  fs.chmodSync(root,0o700);assert.equal(emptyMobilePreparation(root),true);
  fs.mkdirSync(native,{mode:0o700});assert.equal(emptyMobilePreparation(root),true);
  fs.writeFileSync(path.join(native,'source-recipe.json'),'{}');assert.equal(emptyMobilePreparation(root),false);
  fs.unlinkSync(path.join(native,'source-recipe.json'));
  fs.writeFileSync(path.join(root,'upload-started.json'),'{}');assert.equal(emptyMobilePreparation(root),false);
  fs.unlinkSync(path.join(root,'upload-started.json'));
  fs.chmodSync(native,0o755);assert.equal(emptyMobilePreparation(root),false);fs.chmodSync(native,0o700);
  fs.rmdirSync(native);fs.symlinkSync(root,native);assert.equal(emptyMobilePreparation(root),false);fs.unlinkSync(native);
  fs.mkdirSync(native,{mode:0o700});fs.chmodSync(root,0o755);assert.equal(emptyMobilePreparation(root),false);fs.chmodSync(root,0o700);
  assert.equal(emptyMobilePreparation(root+'-missing'),false);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
