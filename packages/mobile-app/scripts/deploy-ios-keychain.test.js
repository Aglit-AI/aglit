'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { assertNotificationKeychainAccess, resolveUnsignedArchiveIdentifierPrefix } = require('./deploy-ios');

function fixture(prefix = 'LEGACY1234.') {
  const bundleId = 'ai.aglit.mobile';
  const sharedGroup = `${prefix}group.${bundleId}`;
  return {
    bundleId, appPrefix: prefix, extensionPrefix: prefix,
    appEntitlements: { 'application-identifier': `${prefix}${bundleId}`, 'keychain-access-groups': [sharedGroup] },
    extensionEntitlements: { 'application-identifier': `${prefix}${bundleId}.NotificationService`, 'keychain-access-groups': [sharedGroup] },
  };
}

test('matching plist prefixes resolve to the shared signed keychain group', () => {
  assert.doesNotThrow(() => assertNotificationKeychainAccess(fixture()));
  const input = fixture();
  input.appPrefix = input.extensionPrefix = 'LEGACY1234';
  assert.doesNotThrow(() => assertNotificationKeychainAccess(input));
});

for (const field of ['appPrefix', 'extensionPrefix']) {
  for (const prefix of ['', undefined, '$(AppIdentifierPrefix)', 'OTHER12345.']) {
    test(`rejects ${field}=${String(prefix)} despite valid signed entitlements`, () => {
      const input = fixture();
      input[field] = prefix;
      assert.throws(() => assertNotificationKeychainAccess(input), /signed shared keychain group/);
    });
  }
}

for (const field of ['appEntitlements', 'extensionEntitlements']) {
  test(`rejects ${field} missing shared-group permission`, () => {
    const input = fixture();
    input[field]['keychain-access-groups'] = ['LEGACY1234.ai.aglit.mobile'];
    assert.throws(() => assertNotificationKeychainAccess(input), /signed shared keychain group/);
  });
}

function signingFixture(prefixes) {
  const bundleIds = { app: 'ai.aglit.mobile', notificationService: 'ai.aglit.mobile.NotificationService', voiceLiveActivity: 'ai.aglit.mobile.VoiceLiveActivity' };
  const distributionProfiles = Object.fromEntries(Object.values(bundleIds).map(id => [id, { path: id }]));
  return {
    config: { teamId: 'OTHERTEAM1', bundleIds, distributionProfiles },
    readProfile: id => `<plist><dict><key>application-identifier</key><string>${prefixes[id] || 'LEGACY1234.'}${id}</string></dict></plist>`,
  };
}

test('unsigned build obtains the application prefix from profiles, independent of team ID', () => {
  const input = signingFixture({});
  assert.equal(resolveUnsignedArchiveIdentifierPrefix(input.config, input), 'LEGACY1234.');
});

test('unsigned build refuses inconsistent profile prefixes', () => {
  const input = signingFixture({ 'ai.aglit.mobile.NotificationService': 'OTHER12345.' });
  assert.throws(() => resolveUnsignedArchiveIdentifierPrefix(input.config, input), /inconsistent/);
});

test('unsigned build refuses missing or wildcard profiles before archiving', () => {
  const input = signingFixture({});
  delete input.config.distributionProfiles['ai.aglit.mobile'];
  assert.throws(() => resolveUnsignedArchiveIdentifierPrefix(input.config, input), /exact provisioning profile/);
  const wildcard = signingFixture({});
  wildcard.readProfile = () => '<key>application-identifier</key><string>LEGACY1234.*</string>';
  assert.throws(() => resolveUnsignedArchiveIdentifierPrefix(wildcard.config, wildcard), /exact provisioning profile/);
});