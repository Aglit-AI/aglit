const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm'), crypto = require('node:crypto'), path = require('node:path');
const { transformSync } = require('esbuild');
function fixture({ postStatus = 200, oversizedPost = false } = {}) {
  const ownerEmail = 'owner@example.invalid', password = Buffer.from('controlled-test-key-not-a-real-password');
  const key = crypto.pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1');
  let auxiliary = 'controlled-auxiliary-fixture';
  let cookie = 'controlled-session-fixture', subject = 'provider-account-original', keyReads = 0;
  const requests = [], writes = [], socketHeaders = [];
  const state = { profile: { info_cache: { 'Profile 11': { user_name: ownerEmail, name: 'Fixture profile' } } } };
  const fakeFs = { lstatSync(p) { return { isDirectory: () => !p.endsWith('/Cookies'), isFile: () => p.endsWith('/Cookies'),
    uid: process.getuid(), dev: 1, ino: p.endsWith('/Profile 11') ? 11 : 1 }; },
    realpathSync: p => p, readFileSync: () => JSON.stringify(state) };
  const fakeProcess = { ...process, platform: 'darwin' };
  class Database {
    constructor(file, options) { assert.equal(options.readOnly, true); assert.match(file, /Profile 11\/Cookies$/); }
    prepare(sql) { assert.match(sql, /expires_utc/); assert.match(sql, /path IN/);
      return { all(cutoff) { assert.equal(typeof cutoff, 'number');
        return ['sessionKey','lastActiveOrg','ion-vk'].map((name) => {
          const value = name === 'lastActiveOrg' ? '10000000-0000-4000-8000-000000000001' : name === 'ion-vk' ? auxiliary : cookie;
          const host_key = '.claude.ai', cipher = crypto.createCipheriv('aes-128-cbc', key, Buffer.alloc(16, 32));
          const plain = Buffer.concat([crypto.createHash('sha256').update(host_key).digest(), Buffer.from(value)]);
          return { host_key, name, encrypted_value: Buffer.concat([Buffer.from('v10'), cipher.update(plain), cipher.final()]) };
        });
      } };
    }
    close() {}
  }
const fakeNet = { async closeAllConnections() {}, async clearStorageData() {},
    async fetch() { throw Error('session.fetch must not substitute the explicit account cookie'); } };
  const nativeNet = { request(options) {
    assert.equal(options.session, fakeNet); assert.equal(options.useSessionCookies, false);
    assert.equal(options.credentials, undefined); assert.equal(options.redirect, 'error');
    const { EventEmitter } = require('node:events'), request = new EventEmitter(), headers = {};
    let aborted = false;
    request.setHeader = (name, value) => { headers[name] = value; };
    request.abort = () => { if (!aborted) { aborted = true; request.emit('abort'); } };
    request.end = body => {
      requests.push({ url: options.url, init: { ...options, headers, body } });
      process.nextTick(() => {
        if (aborted) return;
        const incoming = new EventEmitter(); incoming.headers = {};
        incoming.statusCode = options.method === 'POST' ? postStatus : 200;
        request.emit('response', incoming);
        const data = options.url.endsWith('/api/account') ? JSON.stringify({ uuid: subject,
          email_address: 'provider-alias@example.invalid', memberships: [{ organization: { uuid: '10000000-0000-4000-8000-000000000001' } }] })
          : oversizedPost ? 'x'.repeat(8193) : '{}';
        incoming.emit('data', Buffer.from(data));
        if (!aborted) incoming.emit('end');
      });
    };
    return request;
  } };
  class Socket { constructor(url, options) { socketHeaders.push({ url, headers: options.headers }); } }
  const module = { exports: {} };
  const imports = { 'node:fs': fakeFs, 'node:os': { homedir: () => '/fixture' }, electron: { app: { isReady: () => true }, net: nativeNet, session: { fromPartition(name) { assert.equal(name.startsWith('persist:'), false); return fakeNet; } } },
    'node:child_process': { execFile(file, args, options, callback) {
      assert.equal(file, '/usr/bin/security');
      if (args.includes('-w')) keyReads++;
      callback(null, args.includes('-w') ? Buffer.concat([password, Buffer.from('\n')]) : Buffer.alloc(0));
    } }, 'node:sqlite': { DatabaseSync: Database }, ws: Socket,
    '@aglit-ai/runtime-api/node/providers/voice-bridge/providers/gemini-native-client': { GEMINI_CONSUMER_VOICE_URL: 'https://example.invalid/never-used' } };
  const code = transformSync(fs.readFileSync(path.join(__dirname, 'consumer-voice-account.ts'), 'utf8'), { loader: 'ts', format: 'cjs' }).code;
  vm.runInNewContext(code, { module, exports: module.exports, Buffer, process: fakeProcess, AbortSignal, Request, Response, Headers, URL,
    require(id) { return id in imports ? imports[id] : require(id); } });
  return { ...module.exports, ownerEmail, requests, writes, socketHeaders,
    get keyReads() { return keyReads; },
    rotateAuxiliary() { auxiliary = 'controlled-rotated-auxiliary'; }, replaceAccount() { cookie = 'replacement-fixture'; subject = 'replacement-account'; } };
}
test('only an explicitly selected owner browser profile can read a native provider session', async () => {
  const f = fixture();
  await assert.rejects(() => f.createOriginalBrowserVoiceReader({ ownerId: 'owner', email: 'other@example.invalid',
    profileId: 'Profile 11', provider: 'claude', signal: new AbortController().signal, assertOwner: async () => {} }));
  assert.equal(f.keyReads, 0);
});
test('Claude binds its actual subject independently of the browser email, pins both native origins, and rejects account replacement', async () => {
  const f = fixture(), life = new AbortController();
  const reader = await f.createOriginalBrowserVoiceReader({ ownerId: 'owner', email: f.ownerEmail,
    profileId: 'Profile 11', provider: 'claude', signal: life.signal, assertOwner: async () => {} });
  try {
    const session = await reader.read();
    assert.equal(session.accountId, reader.accountId); assert.equal(f.keyReads, 1);
    assert.equal(f.requests.length, 1, 'the existing account metadata supplies organization membership without another login');
    assert.throws(() => session.transport.openSocket('wss://foreign.example.invalid/socket'));
    await assert.rejects(() => session.transport.postToolResult('https://foreign.example.invalid/tool_result', '{}', life.signal));
    assert.equal(f.socketHeaders.length, 0); assert.equal(f.requests.length, 1);
    const url = 'wss://claude.ai/api/ws/voice/organizations/' + session.transport.organizationId +
      '/chat_conversations/' + session.transport.conversationId;
    session.transport.openSocket(url);
    assert.equal(f.socketHeaders[0].headers.Cookie.includes('controlled-session-fixture'), true);
    assert.equal(f.socketHeaders[0].headers.Cookie.includes('ion-vk='), true, 'retain the provider current first-party security cookies');
    assert.equal(JSON.stringify({ accountId: session.accountId, revision: session.revision }).includes('controlled-session-fixture'), false);
    const post = 'https://claude.ai/api/organizations/' + session.transport.organizationId +
      '/chat_conversations/' + session.transport.conversationId + '/tool_result';
    assert.equal((await session.transport.postToolResult(post, '{"tool_use_id":"fixture"}', life.signal)).status, 200);
    assert.equal(f.requests[1].init.headers.Cookie.includes('controlled-session-fixture'), true);
    assert.equal(f.requests[1].init.headers.Origin, 'https://claude.ai');
    assert.equal(f.requests[1].init.body, '{"tool_use_id":"fixture"}');
    const revision = session.revision; f.rotateAuxiliary();
    assert.equal((await reader.read()).revision, revision, 'auxiliary rotation preserves the authenticated account revision');
    f.replaceAccount(); await assert.rejects(reader.read);
    life.abort(); await assert.rejects(reader.read);
  } finally { reader.close(); life.abort(); }
});

test('native Claude HTTP preserves authorization denial and bounds response data without replay', async () => {
  for (const settings of [{ postStatus: 403 }, { oversizedPost: true }]) {
    const f = fixture(settings), life = new AbortController();
    const reader = await f.createOriginalBrowserVoiceReader({ ownerId: 'owner', email: f.ownerEmail,
      profileId: 'Profile 11', provider: 'claude', signal: life.signal, assertOwner: async () => {} });
    try {
      const session = await reader.read(), url = 'https://claude.ai/api/organizations/' + session.transport.organizationId +
        '/chat_conversations/' + session.transport.conversationId + '/tool_result';
      if (settings.oversizedPost) await assert.rejects(session.transport.postToolResult(url, '{}', life.signal), /Original browser voice session unavailable/);
      else {
        const result = await session.transport.postToolResult(url, '{}', life.signal);
        assert.equal(result.ok, false); assert.equal(result.status, 403);
      }
      assert.equal(f.requests.filter(r => r.init.method === 'POST').length, 1);
      const stopped = new AbortController(); stopped.abort();
      await assert.rejects(session.transport.postToolResult(url, '{}', stopped.signal));
      assert.equal(f.requests.filter(r => r.init.method === 'POST').length, 1, 'aborted input never reaches the provider');
    } finally { reader.close(); life.abort(); }
  }
});
