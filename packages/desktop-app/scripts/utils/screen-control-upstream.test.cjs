'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const upstream = require('./screen-control-upstream.cjs');

test('signature cache rejects failed trust and foreign environment identifiers', () => {
  const vm = require('node:vm');
  const {createRequire} = require('node:module');
  const filename = path.resolve(__dirname, '../build-screen-capture-helper.js');
  const ownRequire = createRequire(filename);
  let verificationStatus = 0;
  let identifier = 'ai.aglit.screen-control.staging';
  const fixture = {exports:{}};
  const context = {module:fixture,__filename:filename,__dirname:path.dirname(filename),console,
    process:{platform:'darwin',argv:[],env:{AGLIT_DESKTOP_ENVIRONMENT:'staging'}},
    require:name=>name==='fs'?{...fs,existsSync:()=>true}:name==='child_process'?{spawnSync:(_command,args)=>
      args[0]==='--verify'?{status:verificationStatus,stderr:'CSSMERR_TP_NOT_TRUSTED'}:
      {status:0,stderr:'Identifier='+identifier+'\nTeamIdentifier=JXF6MR68Q8\n'}}:ownRequire(name)};
  vm.runInNewContext(fs.readFileSync(filename,'utf8'),context,{filename});
  const check=()=>fixture.exports.hasExpectedSignature('/fixture/screen-capture-helper.app','Aglit AI, Inc. (JXF6MR68Q8)');
  assert.equal(check(),true);
  identifier='ai.aglit.screen-control';
  assert.equal(check(),false);
  identifier='ai.aglit.desktop.screen-capture-helper';
  assert.equal(check(),false);
  identifier='ai.aglit.screen-control.staging';
  verificationStatus=1;
  assert.equal(check(),false);
});

test('unrecognized permission source fails closed', () => {
  assert.throws(() => upstream.patchPermissions('new or modified upstream source'), /no longer matches/);
});

test('Dev helper signing uses only the protected native signing boundary', () => {
  const vm=require('node:vm'),{createRequire}=require('node:module');
  const filename=path.resolve(__dirname,'../build-screen-capture-helper.js');
  const ownRequire=createRequire(filename),calls=[];
  let verifications=0;
  const identity='Developer ID Application: Allen Wang (JXF6MR68Q8)';
  const fixture={exports:{}};
  const context={module:fixture,__filename:filename,__dirname:path.dirname(filename),console,
    process:{platform:'darwin',argv:[],env:{AGLIT_DESKTOP_ENVIRONMENT:'dev'}},
    require:name=>name==='fs'?{...fs,existsSync:()=>true}:
      name==='./utils/macos-signing-identity'?{resolveLocalMacSigningIdentity:()=>identity}:
      name==='./utils/managed-macos-signing-keychain'?{signingEnvironment:()=>({CSC_KEYCHAIN:'/owned/signing.keychain-db'})}:
      name.endsWith('/macos-signing-native.cjs')?{signMacCode:(args,options)=>{calls.push({args,options});return {status:0};}}:
      name==='child_process'?{spawnSync:(_command,args)=>{
        assert.notEqual(args[0],'--force','direct codesign signing must never run');
        return args[0]==='--verify'?{status:verifications++===0?1:0}:
          {status:0,stderr:'Identifier=ai.aglit.screen-control.dev\nTeamIdentifier=JXF6MR68Q8\n'};
      }}:ownRequire(name)};
  vm.runInNewContext(fs.readFileSync(filename,'utf8')+'\nmodule.exports.signForTest=signIfConfigured;',context,{filename});
  fixture.exports.signForTest('/fixture/Screen Control.app');
  assert.equal(calls.length,1);
  assert.equal(calls[0].options.timeout,300000);
  assert.equal(calls[0].options.env.AGLIT_GITHUB_RELEASE,undefined);
  assert.equal(calls[0].args[calls[0].args.indexOf('--identifier')+1],'ai.aglit.screen-control.dev');
  assert.equal(calls[0].args[calls[0].args.indexOf('--keychain')+1],'/owned/signing.keychain-db');
  assert.ok(calls[0].args.includes('--timestamp=none'));
  assert.ok(calls[0].args.includes('--entitlements'));
});

test('candidate packaging rejects arbitrary paths and missing compiler digests before signing', () => {
  const filename = path.resolve(__dirname, '../build-screen-capture-helper.js');
  const environment = {...process.env, AGLIT_DESKTOP_ENVIRONMENT:'dev'};
  const script = `const assert=require('node:assert/strict');const {packageValidationCandidate}=require(process.argv[1]);
    assert.throws(()=>packageValidationCandidate({compiledBinaryPath:'/tmp/foreign',expectedBinarySHA256:'a'.repeat(64)}),/Exact completed/);
    assert.throws(()=>packageValidationCandidate({compiledBinaryPath:require('node:path').resolve('packages/desktop-app/native/screen-capture-helper/.build/validation/arm64/debug/screen-capture-helper')}),/Exact completed/);`;
  if (process.platform === 'darwin') execFileSync(process.execPath, ['-e',script,filename],{env:environment,stdio:'pipe'});
});

test('verified source preparation removes foreign TCC clients and repairs mutable source', {
  skip: !process.env.AGLIT_TEST_OCU_ARCHIVE
}, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-screen-control-test-'));
  try {
    const build = path.join(root, '.build');
    fs.mkdirSync(build);
    const archive = path.join(build, 'open-computer-use-' + upstream.revision + '.tar.gz');
    fs.copyFileSync(process.env.AGLIT_TEST_OCU_ARCHIVE, archive);
    const destination = upstream.prepare(root);
    const permissionPath = path.join(destination, 'packages/OpenComputerUseKit/Sources/OpenComputerUseKit/Permissions.swift');
    const actual = fs.readFileSync(permissionPath, 'utf8');
    const current = actual.slice(actual.indexOf('public static func current()'), actual.indexOf('public var summary'));
    assert.match(current, /accessibilityTrusted: AXIsProcessTrusted\(\)/);
    assert.match(current, /screenCaptureGranted: CGPreflightScreenCaptureAccess\(\)/);
    assert.doesNotMatch(current, /TCCAuthorizationStore|persisted\.|permissionGranted\(/);
    assert.match(actual, /return \[PermissionClientRecord\(identifier: identifier, type: 0\)\]/);
    assert.match(actual, /currentAppBundleURL\(\) -> URL\? \{\s*return Bundle.main.bundleURL/);
    assert.ok(fs.existsSync(path.join(destination, 'LICENSE')));
    assert.ok(fs.existsSync(path.join(destination, 'THIRD_PARTY_NOTICES.md')));
    assert.match(fs.readFileSync(path.join(destination, 'Package.swift'), 'utf8'),
      /revision: "2b5256c29ff4e20f2a0d5ee863b62b1a22144434"/);
    // A mutable extracted checkout is never a trusted source receipt.
    fs.writeFileSync(permissionPath, 'tampered');
    upstream.prepare(root);
    assert.equal(fs.readFileSync(permissionPath, 'utf8'), actual);
    // Even a valid-looking tarball is rejected before extraction if bytes differ.
    fs.appendFileSync(archive, 'tampered');
    assert.throws(() => upstream.prepare(root), /archive integrity failed/);
  } finally { fs.rmSync(root, {recursive:true,force:true}); }
});

test('native build requires an explicit environment before doing any work', () => {
  const script = path.resolve(__dirname, '../build-screen-capture-helper.js');
  const env = {...process.env};
  delete env.AGLIT_DESKTOP_ENVIRONMENT;
  assert.throws(() => execFileSync(process.execPath, ['-e', 'require(process.argv[1])', script],
    {env,stdio:'pipe'}), /Explicit production, staging or dev/);
  for (const environment of ['dev','staging','production']) {
    execFileSync(process.execPath, ['-e', 'require(process.argv[1])', script],
      {env:{...env,AGLIT_DESKTOP_ENVIRONMENT:environment},stdio:'pipe'});
  }
  // The canonical production producer is explicit even though its legacy
  // bootstrap omits the scoped environment variable. Arbitrary omissions fail.
  execFileSync(process.execPath, ['-e', 'require(process.argv[1])', script],
    {env:{...env,AGLIT_GITHUB_RELEASE:'1',AGLIT_GITHUB_RELEASE_PACKAGE:'desktop-app'},stdio:'pipe'});
});
