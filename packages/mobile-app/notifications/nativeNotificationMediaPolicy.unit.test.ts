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

test('approval notifications keep only Approve and Reject as background actions', () => {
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
  assert.match(iosSource, /registerNativeNotificationCategories\(\)/);
  assert.match(iosSource, /identifier: "tool_approval"[\s\S]*actions: \[approve, reject\]/);
  const approvalCategorySource = setupSource.match(
    /setNotificationCategoryAsync\('tool_approval', \[([\s\S]*?)\]\);/
  )?.[1];
  assert.ok(approvalCategorySource);
  const approvalActions = Array.from(
    approvalCategorySource.matchAll(/identifier: '([^']+)'/g),
    match => match[1]
  );
  assert.deepEqual(approvalActions, ['approve', 'reject']);
  assert.match(approvalCategorySource, /identifier: 'approve'[\s\S]*buttonTitle: 'Approve'/);
  assert.match(approvalCategorySource, /identifier: 'reject'[\s\S]*buttonTitle: 'Reject'/);
  assert.doesNotMatch(approvalCategorySource, /identifier: 'view_session'/);
  assert.doesNotMatch(setupSource, /identifier: 'approve_all'/);
  assert.doesNotMatch(responseSource, /actionIdentifier === 'approve_all'/);
  assert.doesNotMatch(setupSource, /identifier: 'view'/);
  assert.match(approvalCategorySource, /identifier: 'approve'[\s\S]*opensAppToForeground: false/);
  assert.match(approvalCategorySource, /identifier: 'reject'[\s\S]*opensAppToForeground: false/);
  assert.match(iosSource, /removeResolvedNotification/);
  assert.match(androidSource, /\.cancel\(notificationId\)/);
  assert.match(
    responseSource,
    /isNativeHandledNotificationAction\(Platform\.OS, actionIdentifier\)/
  );
  assert.ok(
    responseSource.indexOf('isNativeHandledNotificationAction(Platform.OS, actionIdentifier)') <
      responseSource.indexOf('setActiveRemoteDeviceId(envelopeDeviceId)'),
    'iOS background actions must exit before notification routing mutates active device state'
  );
  assert.doesNotMatch(iosSource, /"Approved"|"Approving…"/);
  assert.doesNotMatch(androidSource, /"Approved"|"Approving…"/);
  assert.match(responseSource, /RuntimeApiEndpoint\.APPROVE_TOOL_PUBLIC/);
  assert.match(responseSource, /RuntimeApiEndpoint\.REJECT_TOOL_PUBLIC/);
  assert.match(
    responseSource,
    /if \(actionIdentifier === 'approve' \|\| actionIdentifier === 'reject'\)/
  );
  assert.match(responseSource, /if \(!isDefaultTap && !isViewSessionAction\)/);
  assert.match(responseSource, /actionIdentifier === 'view_session'/);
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
  const sessionReplyCategory = setupSource.slice(
    setupSource.indexOf("setNotificationCategoryAsync('session_reply'"),
    setupSource.indexOf("setNotificationCategoryAsync('task_actions'")
  );
  assert.doesNotMatch(sessionReplyCategory, /identifier: 'view_session'/);
  assert.match(setupSource, /setNotificationCategoryAsync\('task_actions'/);
  assert.match(setupSource, /identifier: 'add_todo'[\s\S]*buttonTitle: 'Add Todo'/);
  assert.match(
    setupSource,
    /identifier: 'send_clarification'[\s\S]*buttonTitle: 'Send Clarification'/
  );
  assert.match(setupSource, /setNotificationCategoryAsync\('todo_actions'/);
  assert.match(setupSource, /identifier: 'reopen_todo'[\s\S]*placeholder: 'Reason required/);
  assert.match(responseSource, /actionIdentifier === 'reply'/);
  assert.doesNotMatch(responseSource, /isSuggestedFollowUp/);
  assert.doesNotMatch(setupSource, /identifier: 'followup_[1-3]'/);
  assert.doesNotMatch(setupSource, /setNotificationCategoryAsync\('session_reply_[1-3]'/);
  const foregroundingActions = Array.from(
    setupSource.matchAll(/identifier: '([^']+)'[\s\S]{0,180}?opensAppToForeground: true/g),
    match => match[1]
  );
  assert.deepEqual(new Set(foregroundingActions), new Set(['view_session']));
  assert.match(responseSource, /resolveMobileNotificationReplyText/);
  assert.match(responseSource, /RuntimeApiEndpoint\.PROVIDER_STREAM_PUBLIC/);
  assert.match(androidSource, /class AglitNotificationActionReceiver : BroadcastReceiver/);
  assert.match(androidSource, /Idempotency-Key/);
  assert.match(androidSource, /action == "reopen_todo" && input\.isEmpty\(\)/);
  assert.match(iosSource, /beginBackgroundTask\(withName: "notification-action"\)/);
  assert.match(iosSource, /identifier: "session_reply",\s*actions: \[reply\]/);
  assert.match(iosSource, /"Idempotency-Key"/);
  assert.match(iosSource, /removeResolvedNotification/);
});
