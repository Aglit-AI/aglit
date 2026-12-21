#!/usr/bin/env node
'use strict';
// Run with node --test; AGLIT_TEST_TYPESCRIPT may name an existing compiler.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const crypto = require('node:crypto');
const ts = require(process.env.AGLIT_TEST_TYPESCRIPT || 'typescript');
const root = path.resolve(__dirname, '../..');
const source = p => fs.readFileSync(path.join(root, p), 'utf8');
const controller = 'packages/desktop-app/controller-support/';
const ui = 'packages/host-setup-shared/src/ui/';
function compile(text, dependencies = {}) {
  const result = ts.transpileModule(text, {reportDiagnostics:true, compilerOptions:{
    module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022, jsx:ts.JsxEmit.ReactJSX, esModuleInterop:true,
  }});
  assert.equal(result.diagnostics.filter(d => d.category === ts.DiagnosticCategory.Error).length, 0);
  const module = {exports:{}};
  vm.runInNewContext(result.outputText, {module, exports:module.exports, Buffer, process,
    Error, AbortController, setTimeout, clearTimeout,
    require:id => Object.hasOwn(dependencies,id) ? dependencies[id] : require(id),
  });
  return module.exports;
}
function declaration(text, name) {
  const tree = ts.createSourceFile('fixture.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let found;
  function visit(node) {
    if (ts.isVariableStatement(node) && node.declarationList.declarations.some(d => d.name.getText(tree) === name)) found = node.getText(tree);
    if (!found) ts.forEachChild(node, visit);
  }
  visit(tree); assert.ok(found, 'Missing production declaration '+name);
  return found;
}
const redaction = compile(source(controller+'customer-guest-install-error.ts'));
test('failed installer saves its bounded redacted stderr in the private failure record', async () => {
  const text = source(controller+'customer-mac-guest-provisioning.ts');
  const runText = text.slice(text.indexOf('export async function runCustomerGuestCommand('), text.indexOf('/** Private copy and hash'));
  // Supply the sanitizer without loading unrelated native controller modules.
  const runnable = compile("import {spawn} from 'node:child_process';\nimport {createHash} from 'node:crypto';\n"+
    "import {redactCustomerGuestInstallError} from './redaction';\n"+
    "const parseCustomerGuestAppInstallStep=()=>undefined;\n"+runText, {'./redaction':redaction}).runCustomerGuestCommand;
  const sensitive = ['password=sample-password', 'Authorization: Bearer sample-bearer',
    'api_key=sample-key', 'https://user:sample-password@example.invalid',
    'eyJfakeheader012345678901234567890.fakepayload.signature',
    '-----BEGIN PRIVATE KEY-----\nshort-key-part\n-----END PRIVATE KEY-----'];
  const stderr = 'old output\n'.repeat(2000)+sensitive.join('\n')+'\ncodesign: bundle signature is invalid\n';
  let failure;
  try {
    await runnable(process.execPath, ['-e', 'process.stderr.write('+JSON.stringify(stderr)+');process.exitCode=1'],
      async()=>{}, new AbortController().signal, 10000, 'install');
  } catch (error) { failure=error; }
  assert.ok(failure?.guestCommandFailure);
  const profile = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'aglit-install-error-')));
  fs.chmodSync(profile,0o700);
  try {
    const recorder = declaration(source(controller+'customer-setup-main.ts'),'recordBootstrapFailure');
    const record = compile("import fs from 'node:fs';\nimport path from 'node:path';\n"+
      "import {createHash,randomUUID} from 'node:crypto';\nimport {redactCustomerGuestInstallError} from './redaction';\n"+
      "const customerGuestConfigurationFailure=()=>undefined;\n"+
      "export function record(profile,error){let lastSetupFailure;\n"+recorder+"\nrecordBootstrapFailure('activation',error);}",
      {'./redaction':redaction}).record;
    record(profile,failure);
    const files=fs.readdirSync(profile); assert.equal(files.length,1);
    const recordPath=path.join(profile,files[0]);
    const saved=JSON.parse(fs.readFileSync(recordPath,'utf8'));
    assert.ok(saved.command.stderrTail.endsWith('codesign: bundle signature is invalid\n'));
    assert.ok(saved.command.stderrTail.length<=2000);
    for (const secret of ['sample-password','sample-bearer','sample-key','short-key-part','eyJfakeheader']) assert.ok(!saved.command.stderrTail.includes(secret));
    assert.equal(fs.statSync(recordPath).mode&0o777,0o600);
    assert.match(saved.command.stderrSha256,/^[a-f0-9]{64}$/);
    assert.equal(redaction.redactCustomerGuestInstallError('x'.repeat(20000)),'');
    for (const input of ['key=short-value', 'password:\nshort-value', 'to\x1b[31mken=short-value']) {
      assert.ok(!redaction.redactCustomerGuestInstallError(input).includes('short-value'));
    }
  } finally { fs.rmSync(profile,{recursive:true,force:true}); }
});
test('paused installation reports installation failure without unrelated host storage advice', () => {
  const messages=compile(source(ui+'customerSetupFailureMessage.ts'),{
    '../contracts/customer-guest-app-install-failure':{customerGuestAppInstallSteps:[]},
    '../contracts/customer-windows-setup-save-failure':{parseCustomerWindowsSetupSaveFailureMessage:()=>null},
  });
  const page=source(ui+'CustomerLocalSetupPage.tsx');
  const policy=compile("import {customerSetupFailureDetails} from './messages';\n"+
    "const HOST_FREE_GB_NEEDED=20;\nexport function paused(state,error=null){"+
    ['activeFailure','hostStorageLow','hostStorageNotice'].map(n=>declaration(page,n)).join('\n')+
    "\nreturn {activeFailure,hostStorageNotice};}",{
      './messages':messages,'react/jsx-runtime':{jsx:(tag,props)=>({tag,props}),jsxs:(tag,props)=>({tag,props})},
    }).paused;
  const state={hostFreeGB:18,platform:{os:'mac'},vm:{runtime:{error:'Customer guest command failed: install'}}};
  const failed=policy(state);
  assert.equal(failed.activeFailure.code,'SETUP_GUEST_INSTALLATION_FAILED');
  assert.match(failed.activeFailure.message,/Installing the Aglit app in your mini computer failed/);
  assert.equal(failed.hostStorageNotice,false);
  state.vm.runtime.error='Mini computer disk space is insufficient for installation';
  assert.equal(policy(state).hostStorageNotice,false);
  state.vm.runtime.error='More Mac storage is needed to continue setup';
  assert.ok(policy(state).hostStorageNotice);
  state.hostFreeGB=30;
  assert.equal(policy(state).hostStorageNotice,false);
  assert.match(page,/SetupFailureAlert failure=\{activeFailure\}/);
});
