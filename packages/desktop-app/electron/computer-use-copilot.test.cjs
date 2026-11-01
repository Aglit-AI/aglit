const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const esbuild = require('esbuild');

// Exercise the actual native composition and credential parser. Replace only
// OS storage, owner lookup, device-code network I/O and the inference account.
// The safeStorage substitute performs real authenticated AES-GCM encryption.
const mocks = {
  electron: `
    import {randomBytes,createCipheriv,createDecipheriv} from 'node:crypto';
    const key=randomBytes(32);
    export const app={isReady:()=>true};
    export const safeStorage={
      isEncryptionAvailable:()=>true,getSelectedStorageBackend:()=> 'test_aes_gcm',
      encryptString(value){const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
        return Buffer.concat([iv,cipher.update(value,'utf8'),cipher.final(),cipher.getAuthTag()])},
      decryptString(bytes){if(bytes.length<28)throw Error('Invalid protected ciphertext');
        const decipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12),{authTagLength:16});
        decipher.setAuthTag(bytes.subarray(-16));
        return Buffer.concat([decipher.update(bytes.subarray(12,-16)),decipher.final()]).toString('utf8')},
    };`,
  owner: `export async function currentModelOwner(){return globalThis.__aglitCopilotGlueFixture.actor}`,
  oauth: `
    export {parseCopilotOAuthCredential} from 'fixture-real-oauth';
    export async function beginNativeCopilotDeviceLogin(deps){
      const fixture=globalThis.__aglitCopilotGlueFixture;
      await deps.assertOwner();fixture.begins++;
      await new Promise(resolve=>setImmediate(resolve));
      let finish,reject;
      const ready=new Promise((resolve,fail)=>{finish=resolve;reject=fail});
      const cancel=()=>{fixture.cancels++;reject(Error('Cancelled fixture login'))};
      fixture.completions.push({finish});
      return {userCode:'ABCD-EFGH',verificationUri:'https://github.com/login/device',expiresAt:Date.now()+60000,cancel,
        async complete(){
          deps.signal.addEventListener('abort',cancel,{once:true});
          if(deps.signal.aborted)cancel();
          try{await ready;await deps.assertOwner();
            const bytes=Buffer.from(JSON.stringify({kind:'aglit-copilot-oauth-credential-v1',ownerId:deps.ownerId,
              host:'https://github.com',accessToken:'github-fixture-token',githubUserId:'123',login:'fixture-user'}));
            try{await deps.persistCredential(bytes)}finally{bytes.fill(0)}
          }finally{deps.signal.removeEventListener('abort',cancel)}
        },
      };
    }`,
  account: `
    export function createNativeCopilotModelConnection(deps){let closed=false;globalThis.__aglitCopilotGlueFixture.factories++;
      return {close(){closed=true;globalThis.__aglitCopilotGlueFixture.closes++},
        async read(){if(closed)throw Error('Closed fixture account');await deps.assertOwner();
          if(globalThis.__aglitCopilotGlueFixture.accountUnavailable)throw Error('Fixture catalog network failure');
          if(await deps.readGitHubToken()!=='github-fixture-token')throw Error('Unexpected fixture credential');
          return {id:'local:copilot:123',name:'Fixture',kind:'local',available:true,
            models:[{id:'fixture',provider:'copilot'}],dispatch:async()=>{throw Error('Not an inference fixture')}}},
      };
    }`,
  python: `export const getVenvPythonPath=()=>'/fixture/python';`,
};

test('Copilot native login: protected custody, original owner and explicit OAuth', async t => {
  const outputRoot = process.env.AGLIT_TEST_OUTPUT_ROOT ?? path.join(os.tmpdir(), 'aglit-pipeline-tests');
  fs.mkdirSync(outputRoot, { recursive: true });
  const directory = fs.mkdtempSync(path.join(fs.realpathSync(outputRoot), 'copilot-native-'));
  const repo = path.resolve(__dirname, '../../..');
  const source = path.join(__dirname, 'computer-use-copilot.ts');
  const oauthSource = path.join(__dirname, 'native-copilot-oauth.ts');
  const registrySource = path.join(repo, 'packages/runtime-api/src/node/providers/local-model-connections.ts');
  const outfile = path.join(directory, 'composition.cjs');
  const originalFixture = global.__aglitCopilotGlueFixture;
  const originalFetch = global.fetch;
  const fixture = global.__aglitCopilotGlueFixture = {
    actor: { ownerId: 'owner', sessionId: 'session' }, begins: 0, cancels: 0, closes: 0, factories: 0, completions: [],
  };
  global.fetch = async () => { throw Error('Native composition fixture must not access the network'); };
  let api;
  t.after(async () => {
    try {
      fixture.actor = { ownerId: 'cleanup-owner', sessionId: 'cleanup-session' };
      delete fixture.registration;
      await api?.computerUseCopilotLoginState(storage, '00000000-0000-0000-0000-000000000000').catch(() => undefined);
      await new Promise(resolve => setImmediate(resolve));
      if (api) {
        assert.deepEqual(await api.readLocalModelConnections('owner'), []);
        assert.deepEqual(await api.readLocalModelConnections('concurrent-owner'), []);
      }
    } finally {
      global.fetch = originalFetch;
      if (originalFixture === undefined) delete global.__aglitCopilotGlueFixture;
      else global.__aglitCopilotGlueFixture = originalFixture;
      delete require.cache[outfile];
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
  await esbuild.build({ stdin: { contents: `
      export {loginComputerUseCopilot,computerUseCopilotLoginState,restoreComputerUseCopilot} from ${JSON.stringify(source)};
      export {readLocalModelConnections} from ${JSON.stringify(registrySource)};
      export {safeStorage} from 'electron';`, resolveDir: __dirname, loader: 'ts' },
    outfile, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent', plugins: [{
      name: 'native-copilot-composition-fixture', setup(build) {
        const aliases = [[/^electron$/, 'electron'], [/user-model-connections$/, 'owner'],
          [/native-copilot-oauth$/, 'oauth'], [/native-copilot-account$/, 'account'], [/python-env$/, 'python']];
        build.onResolve({ filter: /.*/ }, args => {
          if (args.path === 'fixture-real-oauth') return { path: oauthSource };
          const alias = aliases.find(([pattern]) => pattern.test(args.path));
          if (alias) return { path: alias[1], namespace: 'fixture' };
        });
        build.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents: mocks[args.path], loader: 'js' }));
      },
    }] });
  api = require(outfile);
  const database = new Map(), writes = [];
  const storage = { userDataPath: path.join(directory, 'profile'),
    async get(namespace, key) {
      if (namespace === 'computer-use') { assert.equal(key, 'registration-owner'); return fixture.registration; }
      assert.equal(namespace, 'native-model-credentials'); return database.get(key);
    },
    async put(namespace, key, value) {
      assert.equal(namespace, 'native-model-credentials'); writes.push({ namespace, key, value }); database.set(key, value);
    },
  };
  const wrongAttempt = '00000000-0000-0000-0000-000000000000';
  let login;
  await t.test('passive discovery, status and missing restore never start OAuth', async () => {
    assert.deepEqual(await api.readLocalModelConnections('owner'), []);
    await assert.rejects(api.restoreComputerUseCopilot(storage));
    await assert.rejects(api.computerUseCopilotLoginState(storage, wrongAttempt));
    assert.equal(fixture.begins, 0);
  });
  await t.test('foreground login starts once and status requires its exact attempt', async () => {
    login = await api.loginComputerUseCopilot(storage);
    assert.equal(login.phase, 'waiting'); assert.equal(fixture.begins, 1); assert.ok(login.attempt_id);
    assert.equal(database.size, 0); assert.deepEqual(await api.loginComputerUseCopilot(storage), login);
    assert.equal(fixture.begins, 1); await assert.rejects(api.computerUseCopilotLoginState(storage, wrongAttempt));
    assert.equal((await api.computerUseCopilotLoginState(storage, login.attempt_id)).phase, 'waiting');
  });
  await t.test('completion stores ciphertext only and registers the model connection', async () => {
    fixture.completions[0].finish(); let view;
    for (let attempt = 0; attempt < 100; attempt++) {
      await new Promise(resolve => setImmediate(resolve));
      view = await api.computerUseCopilotLoginState(storage, login.attempt_id);
      if (view.phase !== 'waiting') break;
    }
    assert.equal(view.phase, 'connected'); assert.equal(writes.length, 1); assert.equal(writes[0].key, 'copilot:owner');
    assert.ok(!JSON.stringify(writes).includes('github-fixture-token'));
    assert.deepEqual(Object.keys(writes[0].value).sort(), ['ciphertext', 'kind']);
    assert.equal((await api.readLocalModelConnections('owner'))[0].id, 'local:copilot:123');
  });
  await t.test('repeated healthy login reuses its mounted account without creating another factory', async () => {
    const factories = fixture.factories, begins = fixture.begins;
    for (let attempt = 0; attempt < 3; attempt++) {
      const view = await api.loginComputerUseCopilot(storage);
      assert.equal(view.phase, 'connected'); assert.equal(view.connection_id, 'local:copilot:123');
    }
    assert.equal(fixture.factories, factories); assert.equal(fixture.begins, begins);
  });
  await t.test('owner changes cancel and unmount the prior connection', async () => {
    fixture.actor = { ownerId: 'other-owner', sessionId: 'other-session' };
    await assert.rejects(api.computerUseCopilotLoginState(storage, login.attempt_id));
    assert.deepEqual(await api.readLocalModelConnections('owner'), []);
    assert.deepEqual(await api.readLocalModelConnections('other-owner'), []); assert.equal(fixture.begins, 1);
  });
  await t.test('only foreground restore reloads the protected credential', async () => {
    fixture.actor = { ownerId: 'owner', sessionId: 'session' };
    assert.deepEqual(await api.readLocalModelConnections('owner'), []);
    await api.restoreComputerUseCopilot(storage); assert.equal(fixture.begins, 1);
    assert.equal((await api.readLocalModelConnections('owner'))[0].id, 'local:copilot:123');
  });
  await t.test('a stored-login catalog failure cannot silently start another OAuth grant', async () => {
    const begins = fixture.begins;
    fixture.actor = { ownerId: 'owner', sessionId: 'new-session' };
    await assert.rejects(api.computerUseCopilotLoginState(storage, login.attempt_id));
    fixture.accountUnavailable = true;
    try {
      for (let attempt = 0; attempt < 3; attempt++) await assert.rejects(api.loginComputerUseCopilot(storage));
      assert.equal(fixture.begins, begins); assert.ok(database.has('copilot:owner'));
      assert.deepEqual(await api.readLocalModelConnections('owner'), []);
    } finally { fixture.accountUnavailable = false; }
    await api.restoreComputerUseCopilot(storage);
  });
  await t.test('a protected GitHub account change invalidates the mounted connection', async () => {
    const original = database.get('copilot:owner');
    database.set('copilot:owner', { kind: original.kind, ciphertext: api.safeStorage.encryptString(JSON.stringify({
      kind: 'aglit-copilot-oauth-credential-v1', ownerId: 'owner', host: 'https://github.com',
      accessToken: 'github-fixture-token', githubUserId: '456', login: 'another-user',
    })).toString('base64') });
    try { await assert.rejects(api.readLocalModelConnections('owner')); }
    finally { database.set('copilot:owner', original); }
  });
  await t.test('the original registered native owner is required for a cached connection', async () => {
    fixture.registration = { userId: 'different-registered-owner' };
    try {
      await assert.rejects(api.computerUseCopilotLoginState(storage, login.attempt_id));
      await assert.rejects(api.readLocalModelConnections('owner'));
    } finally { delete fixture.registration; }
  });
  await t.test('ciphertext tampering denies restore without starting OAuth', async () => {
    fixture.actor = { ownerId: 'other-owner', sessionId: 'other-session' };
    await assert.rejects(api.computerUseCopilotLoginState(storage, login.attempt_id));
    fixture.actor = { ownerId: 'owner', sessionId: 'session' };
    database.get('copilot:owner').ciphertext = Buffer.from('tampered').toString('base64');
    await assert.rejects(api.restoreComputerUseCopilot(storage));
    await assert.rejects(api.loginComputerUseCopilot(storage));
    assert.deepEqual(await api.readLocalModelConnections('owner'), []); assert.equal(fixture.begins, 1);
  });
  await t.test('replacing an existing failed login requires explicit reauthentication', async () => {
    const begins = fixture.begins, previousCiphertext = database.get('copilot:owner').ciphertext;
    const replacement = await api.loginComputerUseCopilot(storage, true);
    assert.equal(replacement.phase, 'waiting'); assert.equal(fixture.begins, begins + 1);
    assert.notEqual(replacement.attempt_id, login.attempt_id);
    assert.equal(database.get('copilot:owner').ciphertext, previousCiphertext);
    fixture.completions[fixture.completions.length - 1].finish(); let view;
    for (let attempt = 0; attempt < 100; attempt++) {
      await new Promise(resolve => setImmediate(resolve));
      view = await api.computerUseCopilotLoginState(storage, replacement.attempt_id);
      if (view.phase !== 'waiting') break;
    }
    assert.equal(view.phase, 'connected'); assert.notEqual(database.get('copilot:owner').ciphertext, previousCiphertext);
  });
  await t.test('concurrent foreground logins share one device flow and attempt', async () => {
    const begins = fixture.begins;
    fixture.actor = { ownerId: 'concurrent-owner', sessionId: 'concurrent-session' };
    const pair = await Promise.all([api.loginComputerUseCopilot(storage), api.loginComputerUseCopilot(storage)]);
    assert.equal(fixture.begins, begins + 1); assert.equal(pair[0].attempt_id, pair[1].attempt_id);
  });
});
