'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const {transformSync} = require('esbuild');
const filename = path.join(__dirname, 'screen-control-native.ts');
const loaded = new Module(filename, module);
loaded.filename = filename;
loaded.paths = Module._nodeModulePaths(__dirname);
loaded._compile(transformSync(fs.readFileSync(filename,'utf8'),
  {loader:'ts',format:'cjs',target:'node20'}).code, filename);
const {verifyScreenControlExecutable} = loaded.exports;


test('source Dev native binding requires original executable hash and actual company host without changing ports', () => {
  const crypto=require('node:crypto');
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'aglit-signed-source-')));
  try{
    const host=path.join(root,'Aglit Computer Use (Dev).app/Contents/MacOS/Electron');
    const helper=path.join(root,'Aglit Screen Control (Dev).app/Contents/MacOS/screen-capture-helper');
    for(const file of [host,helper]){fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,'fixture');}
    const receipt={executable:host,sha256:crypto.createHash('sha256').update(fs.readFileSync(host)).digest('hex')};
    const calls=[];let rejected=false;
    const fakeProcess={versions:{electron:'43.4.1'},defaultApp:true,execPath:host,env:{NODE_ENV:'development',AGLIT_DEV_COMPUTER_USE_ROOT:root,SERVER_PORT:'57317'}};
    const originalEnv=JSON.stringify(fakeProcess.env);
    const fixture={exports:{}},code=transformSync(fs.readFileSync(filename,'utf8'),{loader:'ts',format:'cjs'}).code;
    const fakeRequire=name=>name==='../../../../shared/computer-use-development.cjs'?{readComputerUseDevelopment:()=>receipt}:
      name==='child_process'?{execFileSync:(_command,args)=>{calls.push(args);if(rejected)throw Error('source host signature rejected');}}:loaded.require(name);
    new Function('require','process','module','exports',code)(fakeRequire,fakeProcess,fixture,fixture.exports);
    assert.equal(fixture.exports.verifyScreenControlExecutable(helper),helper);
    assert.match(calls[0].join(' '),/identifier "ai.aglit.desktop.dev"/);assert.match(calls[1].join(' '),/identifier "ai.aglit.screen-control.dev"/);
    assert.equal(JSON.stringify(fakeProcess.env),originalEnv);
    receipt.sha256='0'.repeat(64);calls.length=0;assert.throws(()=>fixture.exports.verifyScreenControlExecutable(helper),/executable receipt/);assert.equal(calls.length,0);
    receipt.sha256=crypto.createHash('sha256').update(fs.readFileSync(host)).digest('hex');rejected=true;
    assert.throws(()=>fixture.exports.verifyScreenControlExecutable(helper),/source host signature rejected/);
    fakeProcess.env.AGLIT_DESKTOP_ENVIRONMENT='unknown';calls.length=0;assert.throws(()=>fixture.exports.verifyScreenControlExecutable(helper),/Explicit production/);assert.equal(calls.length,0);
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('production bootstrap verifies the host before selecting the unsuffixed helper', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-screen-control-production-'));
  try {
    const executable = path.join(root, 'Aglit Screen Control.app/Contents/MacOS/screen-capture-helper');
    fs.mkdirSync(path.dirname(executable),{recursive:true});
    fs.writeFileSync(executable,'fixture');
    fs.writeFileSync(path.join(root,'package.json'), JSON.stringify({name:'@aglit-ai/desktop-app'}));
    const calls = [];
    let rejectHost = false;
    const fakeRequire = name => name === 'electron' ? {app:{isPackaged:true,getAppPath:()=>root}} :
      name === 'child_process' ? {execFileSync:(command,args)=>{
        calls.push(args);
        if (rejectHost) throw Error('host signature rejected');
      }} : loaded.require(name);
    const fakeProcess = {env:{},versions:{electron:'41'},defaultApp:false,
      execPath:'/Applications/Aglit Computer Use.app/Contents/MacOS/Aglit Computer Use'};
    const fixture = {exports:{}};
    const code = transformSync(fs.readFileSync(filename,'utf8'),{loader:'ts',format:'cjs'}).code;
    new Function('require','process','module','exports',code)(fakeRequire,fakeProcess,fixture,fixture.exports);
    assert.equal(fixture.exports.verifyScreenControlExecutable(executable), fs.realpathSync(executable));
    assert.match(calls[0].join(' '), /identifier "ai.aglit.desktop"/);
    assert.match(calls[1].join(' '), /identifier "ai.aglit.screen-control"/);
    assert.doesNotMatch(calls[1].join(' '), /screen-control\.(dev|staging)/);
    rejectHost = true;
    calls.length = 0;
    assert.throws(()=>fixture.exports.verifyScreenControlExecutable(executable), /host signature rejected/);
    assert.equal(calls.length,1);
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});

test('native identity rejects missing environment and executable-only overrides', () => {
  const previous = process.env.AGLIT_DESKTOP_ENVIRONMENT;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-screen-control-admission-'));
  try {
    delete process.env.AGLIT_DESKTOP_ENVIRONMENT;
    assert.throws(() => verifyScreenControlExecutable('/unavailable'), /Explicit production, staging or dev/);
    const executable = path.join(root, 'screen-capture-helper');
    fs.writeFileSync(executable, 'untrusted');
    process.env.AGLIT_DESKTOP_ENVIRONMENT = 'staging';
    assert.throws(() => verifyScreenControlExecutable(executable), /requires its signed app bundle/);
  } finally {
    if (previous === undefined) delete process.env.AGLIT_DESKTOP_ENVIRONMENT;
    else process.env.AGLIT_DESKTOP_ENVIRONMENT = previous;
    fs.rmSync(root,{recursive:true,force:true});
  }
});

test('native identity rejects an unsigned or modified app before launch', {
  skip: process.platform !== 'darwin'
}, () => {
  const previous = process.env.AGLIT_DESKTOP_ENVIRONMENT;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-screen-control-admission-'));
  try {
    process.env.AGLIT_DESKTOP_ENVIRONMENT = 'dev';
    const executable = path.join(root, 'Aglit Screen Control (Dev).app/Contents/MacOS/screen-capture-helper');
    fs.mkdirSync(path.dirname(executable),{recursive:true});
    fs.writeFileSync(executable,'untrusted');
    assert.throws(() => verifyScreenControlExecutable(executable), /codesign/);
  } finally {
    if (previous === undefined) delete process.env.AGLIT_DESKTOP_ENVIRONMENT;
    else process.env.AGLIT_DESKTOP_ENVIRONMENT = previous;
    fs.rmSync(root,{recursive:true,force:true});
  }
});
