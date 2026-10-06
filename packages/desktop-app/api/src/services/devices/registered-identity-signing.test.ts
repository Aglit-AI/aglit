import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import vm from 'node:vm';
import crypto from 'node:crypto';
import ts from 'typescript';
import { registeredIdentityFixture } from '../remote/registered-device-identity.fixture';

function load(file: string, names: string[], globals: Record<string, unknown>) {
  const source = ts.createSourceFile(file, fs.readFileSync(new URL(file, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true);
  let text = source.statements.filter(node => ts.isFunctionDeclaration(node) && names.includes(node.name?.text || '')).map(node=>node.getText(source)).join('\n');
  text += '\n' + names.map(name=>'exports.'+name+' = '+name+';').join('\n');
  const exports = {};
  vm.runInNewContext(ts.transpileModule(text, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }}).outputText, { exports, ...globals });
  return exports as Record<string, (...args: any[]) => Promise<any>>;
}
for(const fails of [false, true]) {
  test('managed email access signs with registered identity; failure=' + fails, async () => {
    const identity = registeredIdentityFixture({ storedDeviceId: 'registered-device', resolutionFails: fails });
    const requests: any[] = [];
    const api = load('../auth/managed-team-email-access.ts', ['checkManagedTeamEmailAccess'], {
      container: { resolve: () => identity.runtime }, RemoteAccessService: 'remote', URL,
      readManagedDeviceIdentity: (_path: string, deviceId: string) => ({ deviceId, privateKey: 'fixture-only' }),
      createDesktopPublicApiClient: () => ({ resolveUrl: () => 'https://unused.invalid/companies/email-access' }),
      signedManagedDeviceRequest: async (request: any) => { requests.push(request); return { allowed: true }; },
    });
    const call = api.checkManagedTeamEmailAccess({ userDataPath: '/unused' }, 'user@example.test');
    if(fails) {
      await assert.rejects(call, /Identity settings unavailable/);
      assert.equal(requests.length, 0);
    } else {
      assert.equal(await call, true);
      assert.equal(requests[0].deviceId, 'registered-device');
    }
  });
  test('voice signing uses registered identity before network; failure=' + fails, async () => {
    const identity = registeredIdentityFixture({ storedDeviceId: 'registered-device', resolutionFails: fails });
    const requests: any[] = [];
    const api = load('../voice/cartesia-speech-service.ts', ['sha256Hex', 'base64Url', 'buildCanonicalDeviceRequest', 'signedDeviceFetch'], {
      container: { resolve: () => identity.runtime }, RemoteAccessService: 'remote',
      Request, Headers, URL, Buffer, Date,
      crypto: { ...crypto, sign: () => Buffer.from('fixture-signature') },
      getAppPrivateKey: () => 'fixture-only',
      SIGNATURE_VERSION: '1', SIGNATURE_ALGORITHM: 'rsa-sha256',
      fetch: async (_url: string, init: any) => { requests.push(init); return { ok: true }; },
    });
    const call = api.signedDeviceFetch('https://unused.invalid/voice');
    if(fails) {
      await assert.rejects(call, /Identity settings unavailable/);
      assert.equal(requests.length, 0);
    } else {
      await call;
      assert.equal(requests[0].headers.get('x-aglit-device-id'), 'registered-device');
    }
  });
}
