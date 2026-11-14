const assert = require('node:assert/strict');
const { createHash, generateKeyPairSync, randomBytes } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { createRequire } = require('node:module');
const path = require('node:path');
const test = require('node:test');
const { build } = require('esbuild');
const { Miniflare } = createRequire(require.resolve('wrangler/package.json'))('miniflare');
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
                mode: 'enroll', origin: new URL(request.url).origin, email: user.email,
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
  const mf = new Miniflare({
    modules: true, script: outputFiles[0].text,
    compatibilityDate: '2024-09-23', compatibilityFlags: ['nodejs_compat', 'enable_request_signal'],
    kvNamespaces: ['USER_SESSIONS'], d1Databases: ['SESSION_AUTHORITY'],
    durableObjects: { PASSKEY_STATE: { className: 'PasskeyState', useSQLite: true } },
    bindings: { SESSION_HMAC_SECRET: randomBytes(32).toString('hex'), ENVIRONMENT: 'development' },
  });
  try {
    const db = await mf.getD1Database('SESSION_AUTHORITY');
    const migration = await readFile(path.join(__dirname, '../../migrations/session-authority/0001_sessions.sql'), 'utf8');
    await db.batch(migration.split(';').map(sql => sql.trim()).filter(Boolean).map(sql => db.prepare(sql)));
    const send = (action, body = {}) => mf.dispatchFetch(origin + action, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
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
    await mf.dispose();
  }
});
