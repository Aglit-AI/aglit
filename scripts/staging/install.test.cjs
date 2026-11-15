const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

function installer(home) {
  const filename = path.join(__dirname, 'install.cjs');
  const module = { exports: {} };
  const context = {
    __dirname, module, process: {platform:'darwin', getuid:()=>0,argv:['node','install.cjs','original-owner','original-binding']}, console,
    require(name) {
      if (name === 'node:os') return {homedir:()=>home};
      if (name === 'node:child_process') return {execFileSync:()=> '"IOPlatformUUID" = "ABC-123"'};
      if (name === './transfer-custody.cjs') return {createCustody:()=>({
        claim:(state,owner,hash)=>{assert.equal(owner,'original-owner');assert.equal(hash,'original-binding');},
        assertNoLegacyCandidate:state=>{fs.lstatSync(path.join(state,'candidate.lock'));throw Object.assign(Error('Legacy lease'),{code:'EEXIST'});},
        complete:()=>assert.fail('A blocked candidate must never complete'),
      })};
      if (name === './runtime.cjs') return {
        privateJson:file=>JSON.parse(fs.readFileSync(file,'utf8')),
        manifestAt:()=>({sourceSha:'b'.repeat(40)}),
        digest:()=> 'c'.repeat(64), ORIGIN:'https://staging.aglit.ai',
      };
      return require(name);
    },
  };
  vm.runInNewContext(fs.readFileSync(filename,'utf8')+'\nmodule.exports=install;', context, {filename});
  return module.exports;
}

for (const valid of [true, false]) {
  test(`existing ${valid?'valid':'unrecognized'} candidate lease prevents replacement`, async t => {
    const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'staging-lease-')));
    t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
    const state=path.join(home,'.aglit-ai/staging');
    const lease=path.join(state,'candidate.lock');fs.mkdirSync(lease,{recursive:true});
    const owner=valid?JSON.stringify({version:1,sourceSha:'a'.repeat(40),artifactSha256:'d'.repeat(64),createdAt:new Date(0).toISOString()}):'unrecognized owner';
    fs.writeFileSync(path.join(lease,'owner.json'),owner);
    fs.writeFileSync(path.join(state,'host.json'),JSON.stringify({hardwareUuid:'ABC-123'}));
    fs.mkdirSync(path.join(state,'transfer.lock'));fs.writeFileSync(path.join(state,'transfer.lock/source'),'b'.repeat(40));
    const slot=path.join(state,'releases/a');fs.mkdirSync(slot,{recursive:true});
    fs.writeFileSync(path.join(slot,'original'),'deployed candidate');fs.symlinkSync(slot,path.join(state,'current'));
    await assert.rejects(installer(home)(), {code:'EEXIST'});
    assert.equal(fs.readFileSync(path.join(lease,'owner.json'),'utf8'),owner);
    assert.equal(fs.realpathSync(path.join(state,'current')),slot);
    assert.equal(fs.readFileSync(path.join(slot,'original'),'utf8'),'deployed candidate');
    assert.equal(fs.existsSync(path.join(state,'retained-candidates')),false);
    assert.equal(fs.readFileSync(path.join(state,'transfer.lock/source'),'utf8'),'b'.repeat(40));
  });
}
