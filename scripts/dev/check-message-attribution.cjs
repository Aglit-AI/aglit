'use strict';
// Run only the sender regressions: node scripts/dev/check-message-attribution.cjs [--before]
// --before reads the unmodified Git HEAD without changing any working files.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {createRequire} = require('node:module');
const root = path.resolve(__dirname, '../..');
let ts;
try { ts = require('typescript'); }
catch { ts = createRequire(path.resolve(root, '../monorepo/package.json'))('typescript'); }
const before = process.argv.includes('--before');
const read = p => before
  ? execFileSync('git', ['show', 'HEAD:' + p], {cwd: root, encoding: 'utf8'})
  : fs.readFileSync(path.join(root, p), 'utf8');
function load(p, mocks = {}) {
  const m = {exports: {}};
  const source = p.endsWith('.ts') ? ts.transpileModule(read(p), {
    compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS},
    reportDiagnostics: true,
  }).outputText : read(p);
  const localRequire = name => {
    if (Object.hasOwn(mocks, name)) return mocks[name];
    if (name.startsWith('node:') || ['fs', 'path'].includes(name)) return require(name);
    throw Error('Unexpected dependency: ' + name);
  };
  vm.runInNewContext(source, {module:m,exports:m.exports,require:localRequire,console,Buffer,
    setTimeout,clearTimeout,process}, {filename:p});
  return m.exports;
}
const hints = JSON.parse(fs.readFileSync(path.join(root, 'packages/types/src/managed-message-hints.json')));
const prompt = load('packages/runtime-api/provider/prompt.cjs', {'@aglit-ai/types/managed-message-hints.json':hints});
const context = load('packages/desktop-app/api/src/services/chat/message-sender-context.ts', {
  '@aglit-ai/runtime-api/provider/prompt':prompt,
  '@aglit-ai/types':{matchesAgentHintCondition:()=>true},
});
const ui = load('packages/runtime-ui/src/components/chat/text/messageAuthor.ts');
const continuation = load('packages/desktop-app/api/src/services/chat/task-continuation-sender.ts', {
  './task-continuation-author':{getTaskContinuationAuthor:()=>undefined},
});
const auth = load('packages/desktop-app/api/src/services/chat/authenticated-message-author.ts', {
  './message-sender-context':context,
  '../core/oauth-storage-schema':{OAuthStorageHelper:{STORAGE_KEY:'oauth',getExplicitCurrentSession:data=>data}},
  '../provider/user-model-connections':{currentModelOwner:async()=>({email:'owner@example.test'})},
});
const origin = {kind:'task',employeeId:'sender',sessionId:'source-session',deviceId:'device',
  title:'Sender task',ticketId:'EFTO-996',taskId:'task'};
const speaker = author => ui.resolveMessageSenderLabel({
  message:{metadata:{author}},isAssistantMessage:false,
  knownUser:{email:'owner@example.test',firstName:'Allen',lastName:'Owner'},
});
const checks = [
  ['forwarded CLI retains source and literal message', () => {
    const wire = load('packages/cli/src/forwarded-chat-message.cjs');
    const source = '12345678-1234-4234-8234-123456789abc';
    const message = 'Hello "reviewer"\nUnicode: 日本語; $HOME and `code`';
    const decoded = wire.decodeForwardedChatMessage(wire.encodeForwardedChatMessage(message,source));
    assert.equal(decoded.message,message);
    assert.equal(decoded.sourceSessionId,source);
    assert.equal(wire.decodeForwardedChatMessage(JSON.stringify(message)).message,message);
    assert.throws(()=>wire.decodeForwardedChatMessage(JSON.stringify({message,sourceSessionId:'bad'})));
  }],
  ['remote CLI session stays visible without local chat metadata', async() => {
    const storage = {get:async()=>({user:{email:'owner@example.test',firstName:'Allen',lastName:'Owner'}})};
    const author = await auth.resolveLocalSdkMessageAuthor(storage,undefined,'remote-source-session');
    assert.match(speaker(author),/Allen Owner via CLI.*remote-source-session/);
    assert.equal(author.kind,'user');
    assert.equal(author.id,'owner@example.test');
  }],

  ['authenticated non-owner review identity never becomes the owner', async()=>{
    const storage = {get:async()=>({user:{email:'owner@example.test',firstName:'Allen',lastName:'Owner'}})};
    const author = await auth.resolveAuthenticatedMessageAuthor(storage,'member@example.test');
    assert.equal(author.id,'member@example.test');
    assert.equal(speaker(author),'member@example.test');
  }],

  ['CLI records the authenticated owner and source session', async()=>{
    const storage = {get:async()=>({user:{email:'owner@example.test',firstName:'Allen',lastName:'Owner'}})};
    assert.equal(typeof auth.resolveLocalSdkMessageAuthor, 'function');
    const author = await auth.resolveLocalSdkMessageAuthor(storage, origin);
    assert.equal(author.kind,'user');
    assert.equal(author.displayName,'Allen Owner via CLI');
    assert.equal(author.origin.sessionId,'source-session');
    assert.match(speaker(author),/via CLI.*source-session/);
  }],
  ['agent label includes sending employee and task', ()=>{
    assert.equal(speaker({kind:'agent',id:'sender',displayName:'Miki',origin}),
      'Miki · EFTO-996 · Sender task');
  }],
  ['prompt preserves sending task and source session', ()=>{
    const input = context.withMessageSenderContext('hello',
      {kind:'agent',id:'sender',displayName:'Miki',origin},'requester@example.test');
    const payload = JSON.parse(input.split('\n')[0].slice(input.indexOf('{')));
    assert.equal(payload.sender.origin.taskId,'task');
    assert.equal(payload.sender.origin.sessionId,'source-session');
  }],
  ['non-owner review member keeps their own name', ()=>{
    assert.equal(speaker({kind:'user',id:'member@example.test',displayName:'Bea Reviewer',role:'reviewer'}),
      'Bea Reviewer');
    assert.equal(speaker({kind:'user',id:'member@example.test',displayName:'member@example.test',role:'reviewer'}),
      'member@example.test');
  }],
  ['automatic continuation is system', async()=>{
    const sender = await continuation.resolveTaskContinuationSender(undefined,async()=>null);
    assert.equal(sender.author.kind,'system');
    assert.equal(speaker(sender.author),'System');
  }],
  ['system prompt unwraps without leaking its context', ()=>{
    const input = prompt.formatAttributedUserInput('Wake up',{sender:{kind:'system',name:'System'}});
    assert.equal(prompt.visibleUserMessage(input),'Wake up');
  }],
  ['unauthenticated historical message stays unknown', ()=>{
    assert.equal(ui.resolveMessageSenderLabel({message:{metadata:{}},isAssistantMessage:false,
      knownUser:{email:'owner@example.test',firstName:'Allen'}}),'Unknown sender');
  }],
];
(async()=>{
  let failed = 0;
  for(const [name,check] of checks) {
    try { await check(); console.log('PASS '+name); }
    catch(error) { failed++; console.log('FAIL '+name+': '+error.message); }
  }
  console.log((before?'BEFORE':'AFTER')+': '+(checks.length-failed)+' passed, '+failed+' failed');
  process.exitCode = failed ? 1 : 0;
})();
