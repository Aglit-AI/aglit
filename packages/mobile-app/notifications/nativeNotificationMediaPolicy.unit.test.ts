import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const mobileRoot = path.resolve(__dirname, '..');

test('native rich notifications never promote appIcon presentation metadata to media', () => {
  const iosSource = fs.readFileSync(
    path.join(mobileRoot, 'ios/NotificationService/NotificationService.swift'),
    'utf8'
  );
  const androidSource = fs.readFileSync(
    path.join(
      mobileRoot,
      'android/app/src/main/java/ai/aglit/mobile/AglitFirebaseMessagingService.kt'
    ),
    'utf8'
  );

  assert.doesNotMatch(iosSource, /nonEmptyString\(userInfo\["appIcon"\]\)/);
  assert.doesNotMatch(androidSource, /decryptedAppIcon/);

  for (const explicitMediaKey of ['imageUrl', 'proofImageUrl', 'thumbnailUrl']) {
    assert.match(iosSource, new RegExp(`userInfo\\["${explicitMediaKey}"\\]`));
    assert.match(androidSource, new RegExp(`decrypted${explicitMediaKey[0].toUpperCase()}${explicitMediaKey.slice(1)}`));
  }
});

test('approval notifications expose approve, always approve, and reject actions', () => {
  const entrySource = fs.readFileSync(path.join(mobileRoot, 'index.js'), 'utf8');
  const setupSource = fs.readFileSync(
    path.join(mobileRoot, 'notifications/mobileNotificationSetup.ts'),
    'utf8'
  );
  const responseSource = fs.readFileSync(
    path.join(mobileRoot, 'hooks/useMobileDeepLinkNotifications.ts'),
    'utf8'
  );

  assert.match(setupSource, /setNotificationCategoryAsync\('tool_approval'/);
  assert.match(entrySource, /configureMobileNotificationSetup\(\)/);
  assert.match(setupSource, /identifier: 'approve'[\s\S]*buttonTitle: 'Approve'/);
  assert.match(setupSource, /identifier: 'approve_all'[\s\S]*buttonTitle: 'Always Approve'/);
  assert.match(setupSource, /identifier: 'reject'[\s\S]*buttonTitle: 'Reject'/);
  assert.match(responseSource, /actionIdentifier === 'approve_all'/);
  assert.match(responseSource, /RuntimeApiEndpoint\.APPROVE_ALL_TOOLS_PUBLIC/);
  assert.match(responseSource, /autoApproveTools: true/);
});
