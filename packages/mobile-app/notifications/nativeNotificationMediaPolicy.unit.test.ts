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
  const iosSource = fs.readFileSync(path.join(mobileRoot, 'ios/AglitAI/AppDelegate.swift'), 'utf8');
  const androidSource = fs.readFileSync(
    path.join(
      mobileRoot,
      'android/app/src/main/java/ai/aglit/mobile/AglitNotificationActionReceiver.kt'
    ),
    'utf8'
  );

  assert.match(setupSource, /setNotificationCategoryAsync\('tool_approval'/);
  assert.match(entrySource, /configureMobileNotificationSetup\(\)/);
  assert.match(setupSource, /identifier: 'approve'[\s\S]*buttonTitle: 'Approve'/);
  assert.match(setupSource, /identifier: 'reject'[\s\S]*buttonTitle: 'Reject'/);
  assert.doesNotMatch(setupSource, /identifier: 'approve_all'/);
  assert.doesNotMatch(responseSource, /actionIdentifier === 'approve_all'/);
  assert.doesNotMatch(setupSource, /identifier: 'view'/);
  assert.match(setupSource, /identifier: 'approve'[\s\S]*opensAppToForeground: false/);
  assert.match(setupSource, /identifier: 'reject'[\s\S]*opensAppToForeground: false/);
  assert.match(iosSource, /acknowledgeApproval/);
  assert.match(androidSource, /if \(action == "approve" \|\| action == "reject"\)/);
  assert.match(responseSource, /RuntimeApiEndpoint\.APPROVE_TOOL_PUBLIC/);
  assert.match(responseSource, /RuntimeApiEndpoint\.REJECT_TOOL_PUBLIC/);
  assert.match(
    responseSource,
    /if \(actionIdentifier === 'approve' \|\| actionIdentifier === 'reject'\)/
  );
  assert.match(responseSource, /if \(!isDefaultTap\)/);
});

test('task and todo actions execute natively without foreground navigation', () => {
  const setupSource = fs.readFileSync(
    path.join(mobileRoot, 'notifications/mobileNotificationSetup.ts'),
    'utf8'
  );
  const responseSource = fs.readFileSync(path.join(mobileRoot, 'App.tsx'), 'utf8');
  const androidSource = fs.readFileSync(
    path.join(
      mobileRoot,
      'android/app/src/main/java/ai/aglit/mobile/AglitNotificationActionReceiver.kt'
    ),
    'utf8'
  );
  const iosSource = fs.readFileSync(path.join(mobileRoot, 'ios/AglitAI/AppDelegate.swift'), 'utf8');

  assert.match(setupSource, /setNotificationCategoryAsync\('session_reply'/);
  assert.match(setupSource, /identifier: 'reply'[\s\S]*textInput:/);
  assert.match(setupSource, /identifier: 'reply'[\s\S]*opensAppToForeground: false/);
  assert.match(setupSource, /setNotificationCategoryAsync\('task_actions'/);
  assert.match(setupSource, /identifier: 'add_todo'[\s\S]*buttonTitle: 'Add Todo'/);
  assert.match(
    setupSource,
    /identifier: 'send_clarification'[\s\S]*buttonTitle: 'Send Clarification'/
  );
  assert.match(setupSource, /setNotificationCategoryAsync\('todo_actions'/);
  assert.match(setupSource, /identifier: 'reopen_todo'[\s\S]*placeholder: 'Reason required/);
  assert.match(responseSource, /actionIdentifier === 'reply' \|\| isSuggestedFollowUp/);
  assert.match(responseSource, /isSuggestedFollowUp/);
  assert.match(responseSource, /resolveMobileNotificationReplyText/);
  assert.match(responseSource, /RuntimeApiEndpoint\.PROVIDER_STREAM_PUBLIC/);
  assert.match(androidSource, /class AglitNotificationActionReceiver : BroadcastReceiver/);
  assert.match(androidSource, /Idempotency-Key/);
  assert.match(androidSource, /action == "reopen_todo" && input\.isEmpty\(\)/);
  assert.match(iosSource, /beginBackgroundTask\(withName: "notification-action"\)/);
  assert.match(iosSource, /"Idempotency-Key"/);
});
