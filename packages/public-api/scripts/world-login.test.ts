import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { AuthorizationService } from '../src/services/authorization-service';
import { gameSignIn } from '../src/worker/game-sign-in';


test('World sign-in uses one-time grants and a live human account', async t => {
  const email = 'test@example.invalid';
  const human = { sessionId: 'reference', expiresAt: new Date(Date.now()+360000).toISOString(), userId: 'fixture', email, principal: 'human' };
  let account: object | null = { id: human.userId, email };
  const logs: unknown[] = [];
  t.mock.method(console, 'warn', (...args: unknown[]) => logs.push(args));
  t.mock.method(AuthorizationService.prototype, 'validateSession', async () => human);
  let revoked = false;
  t.mock.method(AuthorizationService.prototype, 'sessionIsRevoked', async (id: string) => {
    assert.equal(id, 'reference');
    return revoked;
  });
  const env = {
    ENVIRONMENT: 'development', SESSION_HMAC_SECRET: randomBytes(32).toString('hex'),
    USER_REGISTRY: { get: async () => account },
    AGLIT_TAILSCALE_DOMAIN: 'example.ts.net',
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
    assert.equal(url.origin + url.pathname, 'https://agle.example.ts.net:8448/auth/callback');
    assert.equal(url.searchParams.get('state'), state);
    const code = url.searchParams.get('code')!;
    assert.ok(code);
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
    assert.equal(cancel.headers.get('location'), 'https://agle.example.ts.net:8448/auth/callback?state=' + state + '&error=access_denied');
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
  const abandoned = await issue();
  revoked = true;
  assert.equal((await exchange(abandoned)).status, 403);
  revoked = false;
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
    { ...env, AGLIT_TAILSCALE_DOMAIN: undefined } as never)).status, 503);
  t.mock.method(Date, 'now', () => now + 120000);
  for (let i = 0; i < 120; i++) assert.equal((await request('start' + query)).status, 200);
  assert.equal((await start()).status, 429);
  for (const value of [email, session, code, verifier, state, human.userId])
    assert.ok(!JSON.stringify(logs).includes(value));
  for (const reason of ['cancelled','unknown_or_replayed','expired','verifier','account','rate','unavailable'])
    assert.ok(JSON.stringify(logs).includes(reason), reason);
});

test('Production sign-in needs a reviewed address and its own player key, and works on any instance', async t => {
  const human = { sessionId: 'reference', expiresAt: new Date(Date.now() + 86400000).toISOString(),
    userId: 'fixture', email: 'test@example.invalid', principal: 'human' };
  const account = { id: human.userId, email: human.email };
  const logs: unknown[] = [];
  t.mock.method(console, 'warn', (...args: unknown[]) => logs.push(args));
  t.mock.method(AuthorizationService.prototype, 'validateSession', async () => human);
  let revoked = false;
  t.mock.method(AuthorizationService.prototype, 'sessionIsRevoked', async () => revoked);
  const playerKey = randomBytes(32).toString('hex');
  const env = {
    ENVIRONMENT: 'production', SESSION_HMAC_SECRET: randomBytes(32).toString('hex'),
    GAME_PLAYER_ID_SECRET: playerKey, AGLIT_WORLD_ORIGIN: 'https://world.example.invalid',
    USER_REGISTRY: { get: async () => account },
  };
  const base = 'https://aglit.example.invalid/auth/game/';
  const token = () => randomBytes(32).toString('base64url');
  const verifier = token(), state = token();
  const challenge = createHash('sha256').update(verifier).digest('hex');
  const query = (v: object = { v: '2' }) => '?' + new URLSearchParams({ target: 'world', state, challenge, ...v });
  let ip = '192.0.2.1';
  const call = (path: string, init: RequestInit = {}, e: object = env) => gameSignIn(new Request(base + path, {
    ...init, headers: { 'CF-Connecting-IP': ip, ...init.headers as object },
  }), e as never);
  const start = (e: object = env) => call('start' + query(), { headers: { cookie: 'aglit_session_id=' + token() } }, e);
  const post = (path: string, value: object) => {
    const body = JSON.stringify(value);
    return call(path, { method: 'POST', body, headers: {
      'Content-Type': 'application/json', 'Content-Length': String(body.length) } });
  };
  const issue = async () => {
    const res = await start();
    assert.equal(res.status, 303);
    const url = new URL(res.headers.get('location')!);
    assert.equal(url.origin + url.pathname, 'https://world.example.invalid/auth/callback');
    return url.searchParams.get('code')!;
  };
  const exchange = (code: string, extra: object = {}, proof = verifier) =>
    post('exchange', { target: 'world', code, verifier: proof, ...extra });

  // Off until the reviewed address is set; refuses a sloppy address or a missing key.
  assert.equal((await start({ ...env, AGLIT_WORLD_ORIGIN: undefined })).status, 400);
  assert.equal((await start({ ...env, AGLIT_WORLD_ORIGIN: 'https://world.example.invalid/x' })).status, 503);
  assert.equal((await start({ ...env, AGLIT_WORLD_ORIGIN: 'http://world.example.invalid' })).status, 503);
  assert.equal((await start({ ...env, GAME_PLAYER_ID_SECRET: undefined })).status, 503);
  assert.equal((await gameSignIn(new Request(base + 'start' + query()), env as never)).status, 400);
  assert.equal((await call('start' + query({}))).status, 400);
  assert.equal((await call('start' + query({ v: '3' }))).status, 400);
  assert.match(await (await call('start' + query())).text(), /create an Aglit account/);

  // Sealed code: one winner, player id from its own key, check token on request.
  const code = await issue();
  assert.ok(code.length > 43);
  assert.equal((await exchange(code, {}, token())).status, 400);
  const replay = await Promise.all([exchange(code, { check: true }), exchange(code, { check: true })]);
  assert.deepEqual(replay.map(r => r.status).sort(), [200, 400]);
  const identity = await replay.find(r => r.ok)!.json();
  assert.deepEqual(Object.keys(identity).sort(), ['check', 'displayName', 'playerId']);
  const alias = createHmac('sha256', playerKey).update('game:v1:world\0' + human.userId).digest('hex');
  assert.equal(identity.playerId, 'p_' + alias);
  assert.deepEqual(Object.keys(await (await exchange(await issue())).json()).sort(), ['displayName', 'playerId']);

  // Longer sessions recheck the account; a code is never a check token.
  const check = (value: string) => post('check', { target: 'world', check: value });
  assert.equal((await check(identity.check)).status, 204);
  assert.equal((await check(await issue())).status, 400);
  assert.equal((await check(identity.check.slice(0, -2) + 'AA')).status, 400);
  revoked = true;
  assert.equal((await check(identity.check)).status, 403);
  revoked = false;
  const now = Date.now();
  const clock = t.mock.method(Date, 'now', () => now + 12 * 3600000 + 1000);
  assert.equal((await check(identity.check)).status, 400);
  clock.mock.restore();

  // Successful redemptions never use up the shared limit; repeated failures do.
  ip = '192.0.2.2';
  for (let i = 0; i < 40; i++) assert.equal((await exchange(await issue())).status, 200);
  for (let i = 0; i < 30; i++) assert.equal((await exchange(token() + token())).status, 400);
  assert.equal((await exchange(await issue())).status, 429);
  ip = '192.0.2.3';
  assert.equal((await exchange(await issue())).status, 200);

  for (const value of [human.email, code, verifier, state, human.userId, playerKey, identity.check])
    assert.ok(!JSON.stringify(logs).includes(value));
});
