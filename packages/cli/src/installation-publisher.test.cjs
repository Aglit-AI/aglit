const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function fixture() {
  const source = fs.readFileSync(path.join(__dirname, 'installation.cjs'), 'utf8');
  const body = source.slice(source.indexOf('function verifyPublisher('), source.indexOf('function embeddedRelease('));
  const installed = {executable:'/owned/old.app/Contents/MacOS/app', version:'5.0.19581', sourceCommit:'a'.repeat(40), sha256:'b'.repeat(64)};
  const calls = [];
  const context = {path, environment:{appId:'ai.aglit.desktop.staging'}, process:{platform:'darwin'},
    readInstallation:() => installed, run:(program, args) => calls.push({program,args})};
  vm.runInNewContext(body + ';this.verifyPublisher=verifyPublisher;', context);
  return {installed, calls, verify:context.verifyPublisher};
}

test('new archives require Allen’s publisher without accepting the previous team', () => {
  const f = fixture();
  f.verify('/owned/new.app/Contents/MacOS/app', {version:'5.0.20000'});
  const call = f.calls[0];
  assert.equal(call.program, '/usr/bin/codesign');
  assert.ok(call.args.includes('--deep') && call.args.includes('--strict'));
  const requirement = call.args[call.args.indexOf('--test-requirement') + 1];
  assert.match(requirement, /identifier "ai\.aglit\.desktop\.staging"/);
  assert.match(requirement, /JXF6MR68Q8/);
  assert.doesNotMatch(requirement, /8DVJD3J343/);
});

test('legacy launch policy is limited to the exact original installed receipt', () => {
  const f = fixture();
  f.verify(f.installed.executable, f.installed, {allowLegacyInstalled:true});
  assert.match(f.calls[0].args.join(' '), /8DVJD3J343/);
  for (const changed of [
    {...f.installed, executable:'/owned/new.app/Contents/MacOS/app'},
    {...f.installed, version:'5.0.20000'},
    {...f.installed, sourceCommit:'c'.repeat(40)},
    {...f.installed, sha256:'d'.repeat(64)},
  ]) assert.throws(() => f.verify(changed.executable, changed, {allowLegacyInstalled:true}), /original installed runtime/);
  assert.equal(f.calls.length, 1, 'mismatched receipts never reach native authorization');
});
