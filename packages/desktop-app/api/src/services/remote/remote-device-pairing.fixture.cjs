const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const Module = require('node:module');
const crypto = require('node:crypto');
const esbuild = require('esbuild');
const root = path.resolve(__dirname, '../../../../../..');
const selectedSources = process.env.AGLIT_PAIRING_SOURCE_MANIFEST
  ? JSON.parse(fs.readFileSync(process.env.AGLIT_PAIRING_SOURCE_MANIFEST, 'utf8')) : {};
const readSource = filename => fs.readFileSync(selectedSources[path.relative(root, filename)] || filename, 'utf8');
const aliases = {
  '@aglit-ai/crypto/device-identity': path.join(root, 'packages/crypto/src/device-identity.ts'),
  '@aglit-ai/crypto/remote-device-pairing': path.join(root, 'packages/crypto/src/remote-device-pairing.ts'),
  '@aglit-ai/crypto/remote-client-enrollment': path.join(root, 'packages/crypto/src/remote-client-enrollment.ts'),
};
function bundle(file) {
  const output = esbuild.buildSync({ stdin: { contents: readSource(path.join(root, file)), resolveDir: path.dirname(path.join(root, file)), sourcefile: path.join(root, file), loader: 'ts' }, bundle: true, platform: 'node',
    format: 'cjs', packages: 'external', write: false, alias: aliases, logLevel: 'silent' });
  const module = new Module(path.join(root, 'packages/crypto/pairing-check.cjs'));
  module.filename = path.join(root, 'packages/crypto/pairing-check.cjs');
  module.paths = Module._nodeModulePaths(root);
  module._compile(output.outputFiles[0].text, module.filename);
  return module.exports;
}
const pairing = bundle('packages/crypto/src/remote-device-pairing.ts');
const identity = bundle('packages/crypto/src/device-identity.ts');
const sessionCrypto = bundle('packages/crypto/src/remote-session-crypto.ts');
const enrollment = bundle('packages/crypto/src/remote-client-enrollment.ts');
const browser = bundle('packages/public-api-client/src/browser-device-identity.ts');
function source(file, overrides = {}, cache = new Map()) {
  const filename = path.resolve(root, file);
  if (cache.has(filename)) return cache.get(filename).exports;
  const module = { exports: {} }; cache.set(filename, module);
  const code = esbuild.transformSync(readSource(filename), { loader: 'ts', format: 'cjs',
    tsconfigRaw: { compilerOptions: { experimentalDecorators: true } } }).code;
  const requireSource = name => {
    if (Object.hasOwn(overrides, name)) return overrides[name];
    if (name === '@aglit-ai/crypto/remote-device-pairing') return pairing;
    if (name === '@aglit-ai/crypto/remote-client-enrollment') return enrollment;
    if (name === '@aglit-ai/crypto') return { ...identity, ...sessionCrypto };
    if (name === 'tsyringe') return { singleton: () => value => value, inject: () => () => {} };
    if (name.startsWith('.')) {
      const target = path.resolve(path.dirname(filename), name + '.ts');
      if (fs.existsSync(target)) return source(target, overrides, cache);
    }
    return require(name);
  };
  vm.runInNewContext(code, { module, exports: module.exports, require: requireSource,
    console, Buffer, URL, process, setInterval, clearInterval, setTimeout, clearTimeout, setImmediate, structuredClone,
    TextEncoder, TextDecoder, Request, Response, Headers, AbortController, fetch, atob, btoa, crypto: crypto.webcrypto }, { filename });
  return module.exports;
}
function fixture(context) {
  const output = process.env.AGLIT_TEST_OUTPUT_DIR || path.join(os.homedir(), '.aglit-ai/pipeline/device-pairing-dev');
  fs.mkdirSync(output, { recursive: true });
  const profile = fs.mkdtempSync(path.join(output, 'profile-'));
  const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  fs.writeFileSync(path.join(profile, 'app-rsa-key.pem'), rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  const persisted = new Map();
  const storage = { userDataPath: profile,
    async get(db, key) { return structuredClone(persisted.get(JSON.stringify([db, key]))); },
    async entries() { return []; },
    async put(db, key, value) { persisted.set(JSON.stringify([db, key]), structuredClone(value)); } };
  const { RemoteSessionService } = source('packages/desktop-app/api/src/services/remote/remote-session-service.ts');
  const service = new RemoteSessionService(storage);
  context.after(() => { clearInterval(service.nonceCleanupTimer); fs.rmSync(profile, { recursive: true, force: true }); });
  const signing = crypto.generateKeyPairSync('ed25519');
  const encryption = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const binding = { deviceId: 'fixture-computer', authenticatedEmail: 'test@example.com', challengeId: '',
    clientInstanceId: 'fixture-browser', clientSigningPublicKey: signing.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    clientEncryptionPublicKey: encryption.publicKey.export({ type: 'spki', format: 'der' }).toString('base64') };
  let code;
  const init = async () => {
    const challenge = await service.ensurePendingChallenge({ userEmail: binding.authenticatedEmail,
      deviceFingerprint: service.computeDeviceFingerprint(binding.authenticatedEmail, 'fixture-UA', binding.clientInstanceId) });
    binding.challengeId = challenge.challengeId;
    code = service.challenges.get(challenge.challengeId).code;
  };
  const start = message => service.beginDevicePairing(binding, message, 'fixture-UA');
  const finish = (exchangeId, message, bound = binding) => service.finishDevicePairing(bound, exchangeId, message,
    { userAgent: 'fixture-UA', signingKeyAlgorithm: 'Ed25519' });
  const response = async result => {
    const proof = await service.createDeviceIdentityProof(result.session.sessionId, result.sessionToken, binding.deviceId);
    return { authenticated: true, authenticatedEmail: binding.authenticatedEmail,
      sessionId: result.session.sessionId, sessionToken: result.sessionToken,
      serverEncryptionPublicKey: result.serverEncryptionPublicKey, deviceIdentityProof: proof,
      devicePairingProof: { version: 1, exchangeId: result.pairingExchangeId,
        confirmation: pairing.devicePairingConfirmation(result.pairingKey, result.pairingExchangeId, proof) } };
  };
  return { service, storage, signing, encryption, binding, init, start, finish, response, code: () => code };
}
function installBrowserStorage(context) {
  const previous = { localStorage: global.localStorage, window: global.window, document: global.document };
  const values = new Map();
  global.localStorage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  global.window = { crypto: crypto.webcrypto, confirm: () => { throw Error('Unexpected identity-change bypass'); } };
  global.document = { createElement: () => { throw Error('Unexpected manual fingerprint dialog'); } };
  context.after(() => Object.assign(global, previous));
  return values;
}
function expected(f, payload) { return { identityScope: JSON.stringify([f.binding.authenticatedEmail, f.binding.deviceId]),
  deviceId: f.binding.deviceId, authenticatedEmail: f.binding.authenticatedEmail, sessionId: payload.sessionId,
  sessionToken: payload.sessionToken, clientEncryptionPublicKey: f.binding.clientEncryptionPublicKey,
  clientSigningPublicKey: f.binding.clientSigningPublicKey, serverEncryptionPublicKey: payload.serverEncryptionPublicKey }; }
async function pairedPayload(f, transform = value => value) {
  return browser.authenticateRemoteDevicePairing({ code: f.code(), binding: f.binding, request: async request => {
    assert.equal(JSON.stringify(request).includes(f.code()), false, 'code must not be sent');
    if (request.stage === 'start') return { pairing: await f.start(request.message) };
    return transform(await f.response(await f.finish(request.exchangeId, request.message)));
  } });
}


module.exports = { sessionCrypto, fixture, installBrowserStorage, expected, pairedPayload, source, browser, pairing, identity, root };

function authFixture(f, settings = {}) {
  class Settings {}
  const remote = { getRegisteredDeviceId: async () => f.binding.deviceId };
  const container = { resolve(token) {
    if (token === f.service.constructor) return f.service;
    if (token === Settings) return { isAnywhereAccessEnabled: async () => true, isAnywhereAccessTwoFactorRequired: async () => settings.twoFactorRequired !== false };
    if (token === 'RemoteAccessService') return remote;
    if (['FileStorageManager', 'StorageManager'].includes(token)) return f.storage;
    throw Error('Unexpected fixture dependency');
  } };
  const handler = source('packages/desktop-app/api/src/routers/remote-access-public-auth.ts', {
    tsyringe: { container },
    '../services/auth/team-email-access': { checkTeamEmailAccess: async (_storage, email) => email === f.binding.authenticatedEmail },
    '../services/remote/team-enrollment-trust': { currentEnrollmentTeam: async () => settings.useActualEnrollmentState
      ? await f.storage.get('security/team-enrollment', 'current') ?? null : settings.team ?? null },
    '../services/remote/team-enrollment-broadcast': { broadcastClientEnrollment: async (...args) => settings.broadcast?.(...args) },
    '../services/package/aglit-reference-api-key-service': {},
    '../services/workspace/workspace-service': {},
    '../services/remote/remote-access-service': {},
    '../services/remote/remote-session-service': { RemoteSessionService: f.service.constructor, REMOTE_SESSION_COOKIE: 'aglit_remote_session' },
    './remote-access-assets-server': { RemoteAccessAssetsServer: { setRemoteSessionCookie() {} } },
    '../utils/public-api-client': {},
    '../services/core/file-storage-manager': {},
    '../services/system-settings-service': { SystemSettingsService: Settings },
    '../services/agent/system/root-agent': { ROOT_EMPLOYEE_ID: 'root-agent' },
    '../services/devices/employee-device-scope': { resolveKeyBoundEmployeeScope: async () => null },
    '../utils/remote-auth-headers': { PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER: 'x-aglit-user-email' },
  });
  return async (body, principal = f.binding.authenticatedEmail, target = f.binding.deviceId, options = {}) => {
    let resolve, reject;
    const response = new Promise((yes, no) => { resolve = yes; reject = no; });
    const timeout = setTimeout(() => reject(Error('Auth handler response timed out')), 10000);
    const req = { body, baseUrl: '/remote-access/api', path: '/auth', employeeId: 'root-agent',
      query: { deviceId: target, ...options.query }, params: {}, cookies: {}, headers: { 'user-agent': 'fixture-UA', 'x-aglit-client-instance': f.binding.clientInstanceId, 'x-aglit-user-email': f.binding.authenticatedEmail },
      ...(principal ? { remoteUser: { email: principal } } : {}),
      get(name) { return this.headers[name.toLowerCase()]; } };
    let status = 200;
    const res = { locals: {}, status(value) { status = value; return this; },
      json(payload) { resolve({ status, payload }); return this; } };
    try { await (options.method === 'GET' ? handler.handleGetPublicRouteAuthState : handler.handleCreatePublicRouteAuthSession)(req, res); return await response; }
    finally { clearTimeout(timeout); }
  };
}
module.exports.authFixture = authFixture;
