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
    assert.match(
      androidSource,
      new RegExp(`decrypted${explicitMediaKey[0].toUpperCase()}${explicitMediaKey.slice(1)}`)
    );
  }
});

test('approval notifications expose only working approve and reject actions', () => {
  const entrySource = fs.readFileSync(path.join(mobileRoot, 'index.js'), 'utf8');
  const setupSource = fs.readFileSync(
    path.join(mobileRoot, 'notifications/mobileNotificationSetup.ts'),
    'utf8'
  );
  const responseSource = fs.readFileSync(path.join(mobileRoot, 'App.tsx'), 'utf8');

  assert.match(setupSource, /setNotificationCategoryAsync\('tool_approval'/);
  assert.match(entrySource, /configureMobileNotificationSetup\(\)/);
  assert.match(setupSource, /identifier: 'approve'[\s\S]*buttonTitle: 'Approve'/);
  assert.match(setupSource, /identifier: 'reject'[\s\S]*buttonTitle: 'Reject'/);
  assert.doesNotMatch(setupSource, /identifier: 'approve_all'/);
  assert.doesNotMatch(responseSource, /actionIdentifier === 'approve_all'/);
  assert.doesNotMatch(setupSource, /identifier: 'view'/);
  assert.doesNotMatch(setupSource, /opensAppToForeground: false/);
  assert.match(setupSource, /identifier: 'approve'[\s\S]*opensAppToForeground: true/);
  assert.match(setupSource, /identifier: 'reject'[\s\S]*opensAppToForeground: true/);
  assert.match(responseSource, /RuntimeApiEndpoint\.APPROVE_TOOL_PUBLIC/);
  assert.match(responseSource, /RuntimeApiEndpoint\.REJECT_TOOL_PUBLIC/);
  assert.match(responseSource, /if \(actionIdentifier === 'approve' \|\| actionIdentifier === 'reject'\)/);
  assert.match(responseSource, /if \(!isDefaultTap\)/);
});

test('input-needed notifications support the shared native reply action on iOS and Android', () => {
  const setupSource = fs.readFileSync(
    path.join(mobileRoot, 'notifications/mobileNotificationSetup.ts'),
    'utf8'
  );
  const responseSource = fs.readFileSync(path.join(mobileRoot, 'App.tsx'), 'utf8');
  const androidSource = fs.readFileSync(
    path.join(
      mobileRoot,
      'android/app/src/main/java/ai/aglit/mobile/AglitFirebaseMessagingService.kt'
    ),
    'utf8'
  );

  assert.match(setupSource, /setNotificationCategoryAsync\('session_reply'/);
  assert.match(setupSource, /identifier: 'reply'[\s\S]*textInput:/);
  assert.match(setupSource, /identifier: 'reply'[\s\S]*opensAppToForeground: true/);
  assert.match(responseSource, /actionIdentifier === 'reply' \|\| isSuggestedFollowUp/);
  assert.match(responseSource, /isSuggestedFollowUp/);
  assert.match(responseSource, /resolveMobileNotificationReplyText/);
  assert.match(responseSource, /RuntimeApiEndpoint\.PROVIDER_STREAM_PUBLIC/);
  assert.match(androidSource, /override val categoryId: String\? = notificationData\.categoryId/);
  assert.match(androidSource, /override val isAutoDismiss: Boolean = notificationData\.autoDismiss/);
});
