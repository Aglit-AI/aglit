import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { AuthorizationService } from '../src/services/authorization-service';
import { gameSignIn } from '../src/worker/game-sign-in';
import { gameGrants } from '../src/worker/game-grants';

test('World sign-in uses one-time grants and a live human account', async t => {
  const email = 'test@example.invalid';
  const human = { userId: 'fixture', email, principal: 'human' };
  let account: object | null = { id: human.userId, email };
  const logs: unknown[] = [];
  t.mock.method(console, 'warn', (...args: unknown[]) => logs.push(args));
  t.mock.method(AuthorizationService.prototype, 'validateSession', async () => human);
  const data = new Map();
  const tx = {
    get: (k: string) => data.get(k),
    put: (k: string, v: unknown) => data.set(k, v),
    delete: (k: string) => data.delete(k),
    list: ({ prefix }: { prefix: string }) => new Map([...data].filter(([k]) => k.startsWith(prefix))),
  };
  let tail = Promise.resolve();
  const ctx = { storage: { transaction: (work: Function) => {
    const result = tail.then(() => work(tx));
    tail = result.then(() => undefined);
    return result;
  } } };
  const stub = { fetch: (url: string, init: RequestInit) =>
    gameGrants(ctx as never, new Request(url, init)) };
  const env = {
    ENVIRONMENT: 'development', SESSION_HMAC_SECRET: randomBytes(32).toString('hex'),
    USER_REGISTRY: { get: async () => account },
    SITES_STATE: { idFromName: String, get: () => stub },
  };
  const base = 'https://dev.aglit.ai/auth/game/';
  const token = () => randomBytes(32).toString('base64url');
  const verifier = token(), state = token(), session = token();
  const challenge = createHash('sha256').update(verifier).digest('hex');
  const query = '?' + new URLSearchParams({ target: 'world', state, challenge });
  const request = (path: string, init?: RequestInit) =>
    gameSignIn(new Request(base + path, init), env as never);
  const start = () => request('start' + query, { headers: { cookie: 'aglit_session_id=' + session } });
  const issue = async () => {
    const res = await start();
    assert.equal(res.status, 303);
    const url = new URL(res.headers.get('location')!);
    assert.equal(url.origin + url.pathname, 'http://localhost:8781/auth/callback');
    assert.equal(url.searchParams.get('state'), state);
    const code = url.searchParams.get('code')!;
    assert.ok(!JSON.stringify([...data]).includes(code));
    return code;
  };
  const exchange = (code: string, proof = verifier) => {
    const body = JSON.stringify({ target: 'world', code, verifier: proof });
    return request('exchange', { method: 'POST', body, headers: {
      'Content-Type': 'application/json', 'Content-Length': String(body.length),
    } });
  };
  assert.match(await (await request('start' + query)).text(), /create an Aglit account/);
  for (const path of ['cancel', 'resume']) {
    const cancel = await request(path + query);
    assert.equal(cancel.headers.get('location'), 'http://localhost:8781/auth/callback?state=' + state + '&error=access_denied');
  }
  assert.equal((await request('start' + query.replace('world', 'other'))).status, 400);
  assert.equal((await request('start' + query + '&target=world')).status, 400);
  const code = await issue();
  assert.equal((await exchange(code, token())).status, 400);
  const responses = await Promise.all([exchange(code), exchange(code)]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 400]);
  const identity = await responses.find(r => r.ok)!.json();
  assert.deepEqual(Object.keys(identity).sort(), ['displayName', 'playerId']);
  assert.match(identity.playerId, /^p_[a-f0-9]{64}$/);
  assert.match(identity.displayName, /^Player [A-F0-9]{6}$/);
  assert.deepEqual(await (await exchange(await issue())).json(), identity);
  const expiring = await issue();
  const now = Date.now();
  const clock = t.mock.method(Date, 'now', () => now + 60000);
  assert.equal((await exchange(expiring)).status, 400);
  clock.mock.restore();
  for (const blocked of [null, { ...human, id: human.userId, disabled: true }]) {
    const pending = await issue();
    const active = account;
    account = blocked;
    assert.equal((await exchange(pending)).status, 403);
    assert.equal((await start()).status, 403);
    account = active;
  }
  assert.equal((await gameSignIn(new Request(base + 'start' + query),
    { ...env, SITES_STATE: undefined } as never)).status, 503);
  t.mock.method(Date, 'now', () => now + 120000);
  for (let i = 0; i < 120; i++) assert.equal((await request('start' + query)).status, 200);
  assert.equal((await start()).status, 429);
  for (const value of [email, session, code, verifier, state, human.userId])
    assert.ok(!JSON.stringify(logs).includes(value));
  for (const reason of ['cancelled','unknown_or_replayed','expired','verifier','account','rate','unavailable'])
    assert.ok(JSON.stringify(logs).includes(reason), reason);
});
