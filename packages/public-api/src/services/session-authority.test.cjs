const assert = require('node:assert/strict');
const { createHash, generateKeyPairSync, randomBytes } = require('node:crypto');
const { readFile, writeFile, mkdtemp, rm } = require('node:fs/promises');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const { tmpdir } = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');
const { createRequire } = require('node:module');
const path = require('node:path');
const test = require('node:test');
const { build } = require('esbuild');
const { openOrangeTools } = require('../../../../scripts/dev/open-orange-tools.cjs');
const { encodeCBOR } = createRequire(require.resolve('@simplewebauthn/server'))('@levischuck/tiny-cbor');

const origin = 'https://console.aglit.app';

function makeCredential(options) {
  const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const { x, y } = publicKey.export({ format: 'jwk' });
  const credentialId = randomBytes(32);
  const id = credentialId.toString('base64url');
  const cose = encodeCBOR(new Map([
    [1, 2], [3, -7], [-1, 1], [-2, Buffer.from(x, 'base64url')], [-3, Buffer.from(y, 'base64url')],
  ]));
  const length = Buffer.alloc(2);
  length.writeUInt16BE(credentialId.length);
  const authData = Buffer.concat([
    createHash('sha256').update(options.rp.id).digest(),
    Buffer.from([0x45]), Buffer.alloc(4), Buffer.alloc(16), length, credentialId, cose,
  ]);
  const attestation = encodeCBOR(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]));
  return {
    id, rawId: id, type: 'public-key',
    response: {
      attestationObject: Buffer.from(attestation).toString('base64url'),
      clientDataJSON: Buffer.from(JSON.stringify({
        type: 'webauthn.create', challenge: options.challenge, origin,
      })).toString('base64url'),
    },
    clientExtensionResults: {},
  };
}

test('local D1 rejects older sessions after WebAuthn enrollment and serves routine requests without Durable Objects', async () => {
  const migration = await readFile(path.join(__dirname, '../../migrations/session-authority/0001_sessions.sql'), 'utf8');
  const { outputFiles } = await build({
    stdin: {
      resolveDir: __dirname, loader: 'ts', contents: `
        import { createAuthorizationService } from './authorization-service';
        import { accountPasskeyId, passkeyRequest } from './passkey-service';
        export { PasskeyState } from '../worker/passkey-state';

        const user = { id: 'local-test', email: 'local-test@example.com' };
        export default {
          async fetch(request, env) {
            const usage = { d1Queries: 0, rowsRead: 0, rowsWritten: 0, durableObjectCalls: 0 };
            const measured = {
              ...env,
              SESSION_AUTHORITY: {
                prepare(sql) {
                  return { bind(...args) {
                    const statement = env.SESSION_AUTHORITY.prepare(sql).bind(...args);
                    return { async first() {
                      const result = await statement.all();
                      usage.d1Queries++;
                      usage.rowsRead += result.meta.rows_read;
                      usage.rowsWritten += result.meta.rows_written;
                      return result.results[0] ?? null;
                    } };
                  } };
                },
              },
              PASSKEY_STATE: {
                idFromName: name => env.PASSKEY_STATE.idFromName(name),
                get(id) {
                  return { fetch(...args) {
                    usage.durableObjectCalls++;
                    return env.PASSKEY_STATE.get(id).fetch(...args);
                  } };
                },
              },
            };
            const action = new URL(request.url).pathname;
            const input = await request.json();
            if (action === '/initialize') {
              const statements = ${JSON.stringify(migration.split(';').map(sql => sql.trim()).filter(Boolean))};
              await env.SESSION_AUTHORITY.batch(statements.map(sql => env.SESSION_AUTHORITY.prepare(sql)));
              return new Response(null, { status: 204 });
            }
            const auth = createAuthorizationService(action === '/validate' ? measured :
              action === '/validate-legacy' ? { ...measured, SESSION_AUTHORITY: undefined } : env);
            if (action === '/create') return Response.json(auth.toSessionCookieValue(await auth.createSession(user)));
            if (action === '/validate' || action === '/validate-legacy') {
              const session = await auth.validateSession(input.token);
              return Response.json(usage, { status: session ? 200 : 401 });
            }
            if (action === '/logout') return Response.json(await auth.invalidateSession(input.token));
            const accountId = accountPasskeyId(user.email);
            if (action === '/issue' || action === '/disable') {
              const session = await auth.validateSession(input.token);
              if (!session) return new Response(null, { status: 401 });
              if (action === '/disable') return passkeyRequest(env, accountId, action, {
                sessionId: session.sessionId, version: session.passkeyVersion,
              });
              return passkeyRequest(env, accountId, '/issue', {
                mode: 'enroll', origin: ${JSON.stringify(origin)}, email: user.email,
                sessionId: session.sessionId, sessionToken: input.token, payload: { enabled: true },
              });
            }
            return passkeyRequest(env, accountId, action, input);
          },
        };
      `,
    },
    bundle: true, format: 'esm', platform: 'node', write: false,
  });
  const { cli } = openOrangeTools();
  const directory = await mkdtemp(path.join(tmpdir(), 'aglit-session-authority-'));
  let child, closed;
  try {
    await writeFile(path.join(directory, 'worker.mjs'), outputFiles[0].text);
    await writeFile(path.join(directory, 'worker.json'), JSON.stringify({
      name: 'session-authority-fixture', main: 'worker.mjs', no_bundle: true,
      compatibility_date: '2024-09-23', compatibility_flags: ['nodejs_compat', 'enable_request_signal'],
      kv_namespaces: [{binding: 'USER_SESSIONS', id: 'sessions'}],
      d1_databases: [{binding: 'SESSION_AUTHORITY', database_name: 'sessions', database_id: '2414d008-59b5-4aea-8159-cee7af6e29ad'}],
      durable_objects: {bindings: [{name: 'PASSKEY_STATE', class_name: 'PasskeyState'}]},
      migrations: [{tag: 'v1', new_sqlite_classes: ['PasskeyState']}],
      vars: {SESSION_HMAC_SECRET: randomBytes(32).toString('hex'), ENVIRONMENT: 'development'},
    }), {mode: 0o600});
    child = spawn(process.execPath, [cli, 'dev', '-c', 'worker.json', '--ip', '127.0.0.1', '--port', '0', '--json'], {
      cwd: directory, env: { HOME: directory, PATH: process.env.PATH, DO_NOT_TRACK: '1' }, stdio: ['ignore','pipe','inherit'],
    });
    closed = once(child, 'close');
    const lines = createInterface({input: child.stdout});
    const ready = new Promise(resolve => lines.on('line', line => {
      try {
        const event = JSON.parse(line);
        if (event.type === 'ready' && /^http:\/\/127\.0\.0\.1:\d+$/.test(event.url)) resolve(event.url);
      } catch { /* Other runner output. */ }
    }));
    const address = await Promise.race([ready, closed.then(() => null), delay(30000, null, {ref:false})]);
    assert.ok(address, 'OpenOrange fixture must be listening on loopback');
    const send = (action, body = {}) => fetch(address + action, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    assert.equal((await send('/initialize')).status, 204);
    const enrolling = await (await send('/create')).json();
    const older = await (await send('/create')).json();
    assert.equal((await send('/validate', { token: older })).status, 200);
    const { nonce, browserSecret, pollSecret } = await (await send('/issue', { token: enrolling })).json();
    const enrollment = { nonce, secret: browserSecret };
    const { options } = await (await send('/options', enrollment)).json();
    const verify = await send('/verify', { ...enrollment, credential: makeCredential(options) });
    assert.equal(verify.status, 200, await verify.text());
    const complete = await send('/complete', { nonce, secret: pollSecret });
    assert.equal(complete.status, 200, await complete.text());
    assert.equal((await send('/validate', { token: older })).status, 401);
    const unverified = await (await send('/create')).json();
    assert.equal((await send('/validate', { token: unverified })).status, 401);

    const usage = { workerRequests: 100, d1Queries: 0, rowsRead: 0, rowsWritten: 0, durableObjectCalls: 0 };
    for (let i = 0; i < usage.workerRequests; i++) {
      const response = await send('/validate', { token: enrolling });
      assert.equal(response.status, 200);
      const sample = await response.json();
      for (const key of Object.keys(sample)) usage[key] += sample[key];
    }
    assert.equal(usage.d1Queries, 100);
    assert.equal(usage.durableObjectCalls, 0);
    assert.equal(usage.rowsWritten, 0);
    console.log(JSON.stringify(usage));
    let legacyCalls = 0;
    for (let i = 0; i < usage.workerRequests; i++) {
      const response = await send('/validate-legacy', { token: enrolling });
      assert.equal(response.status, 200);
      legacyCalls += (await response.json()).durableObjectCalls;
    }
    assert.equal(legacyCalls, 100);
    console.log(JSON.stringify({ legacyWorkerRequests: 100, legacyDurableObjectCalls: legacyCalls }));
    assert.equal((await send('/disable', { token: enrolling })).status, 200);
    assert.equal((await send('/validate', { token: older })).status, 401);
    assert.equal(await (await send('/logout', { token: enrolling })).json(), true);
    assert.equal((await send('/validate', { token: enrolling })).status, 401);
  } finally {
    try {
      if (child && child.exitCode === null && !child.signalCode) child.kill();
      if (closed) await closed;
    } finally { await rm(directory, {recursive: true, force: true}); }
  }
});
