import { Platform } from 'react-native';
import { TASK_LIFECYCLE_ACTIONS } from '@aglit-ai/types';
import { SharedKeychainModule } from '../config/mobileAppConstants';

import * as Notifications from 'expo-notifications';
import { setMobileNotificationCategoryAsync } from './mobileNotificationCategories';
import { canPresentNativeTaskNotification } from '../on-device-computer/taskNotifications';
import { isNativeTaskNotification } from './mobileNotificationRuntime';

let hasConfiguredMobileNotifications = false;
let androidBackgroundRepliesReady = false;

export function enableAndroidBackgroundNotificationReplies(): void {
  androidBackgroundRepliesReady = true;
  configureMobileNotificationSetup(true);
}
const hiddenNotification = {
  shouldPlaySound: false,
  shouldSetBadge: false,
  shouldShowBanner: false,
  shouldShowList: false,
};

const visibleNotification = {
  shouldPlaySound: false,
  shouldSetBadge: false,
  shouldShowBanner: true,
  shouldShowList: true,
};

export function configureMobileNotificationSetup(refresh = false): void {
  if ((hasConfiguredMobileNotifications && !refresh) || Platform.OS === 'web') {
    return;
  }
  hasConfiguredMobileNotifications = true;

  Notifications.setNotificationHandler({
    handleNotification: async notification => {
      if (isNativeTaskNotification(notification.request.content.data)) {
        try { return await canPresentNativeTaskNotification(notification.request) ? visibleNotification : hiddenNotification; }
        catch { return hiddenNotification; }
      }
      if (Platform.OS !== 'ios') return visibleNotification;
      // Native presentation owns encrypted iOS alerts, including raw APNs
      // payloads. JavaScript never grants private display or queues decrypted
      // local content that could survive an account change.
      const data = notification.request.content.data;
      if (data && ('encryptedPayload' in data || '_aglitForegroundPresentationToken' in data)) {
        return hiddenNotification;
      }
      return visibleNotification;
    },
  });

  if (Platform.OS === 'android') {
    void Notifications.setNotificationChannelAsync('default', {
      name: 'Default',
      importance: Notifications.AndroidImportance.DEFAULT,
    });
  }

  // Tapping any notification opens the app at its chat, so no open button.
  void setMobileNotificationCategoryAsync('notification_open', []);

  // Old native shells must keep their foreground fallback until rebuilt with
  // the response-completion handoff; otherwise iOS can suspend a reply mid-send.
  const replyOpensApp = Platform.OS === 'android' ? !androidBackgroundRepliesReady :
    Platform.OS !== 'ios' || !SharedKeychainModule?.pendingNotificationActions ||
    !SharedKeychainModule.notificationApprovalDeadline || !SharedKeychainModule.finishNotificationApproval;
  const replyOptions = {
    opensAppToForeground: replyOpensApp,
    isAuthenticationRequired: !replyOpensApp,
  };
  const replyAction = {
    identifier: 'reply',
    buttonTitle: 'Reply',
    options: replyOptions,
    textInput: { submitButtonTitle: 'Send', placeholder: 'Type your reply…' },
  };
  // Older iOS delegates only retain background execution for chat replies.
  const foregroundReplyAction = {
    ...replyAction,
    options: { opensAppToForeground: true, isAuthenticationRequired: true },
  };

  // Older shells and platforms without a background response handoff still
  // need the foreground to submit a verified request.
  const approvalOpensApp = Platform.OS !== 'ios' ||
    !SharedKeychainModule?.pendingNotificationApprovals ||
    !SharedKeychainModule.notificationApprovalDeadline || !SharedKeychainModule.finishNotificationApproval;
  const approvalActions: Parameters<typeof setMobileNotificationCategoryAsync>[1] = [
    {
      identifier: 'approve',
      buttonTitle: 'Approve',
      options: {
        opensAppToForeground: approvalOpensApp,
        isAuthenticationRequired: !approvalOpensApp,
      },
    },
    {
      identifier: 'reject',
      buttonTitle: 'Reject',
      options: {
        isDestructive: true,
        opensAppToForeground: approvalOpensApp,
        isAuthenticationRequired: !approvalOpensApp,
      },
      textInput: {
        submitButtonTitle: 'Reject',
        placeholder: 'Type a rejection reason…',
      },
    },
  ];
  void setMobileNotificationCategoryAsync('tool_approval', [...approvalActions, foregroundReplyAction]);
  void setMobileNotificationCategoryAsync('tool_approval_resource', [
    { identifier: 'open_approval_resource', buttonTitle: 'Open resource', options: { opensAppToForeground: true, isAuthenticationRequired: true } },
    ...approvalActions, foregroundReplyAction,
  ]);

  void setMobileNotificationCategoryAsync('session_reply', [replyAction]);
  if (Platform.OS === 'ios') {
    // Give iOS an action menu before it can enter inline Reply.
    void setMobileNotificationCategoryAsync('session_clarification', [
      {
        identifier: 'view_notification',
        buttonTitle: 'Open Chat',
        options: { opensAppToForeground: true, isAuthenticationRequired: true },
      },
      replyAction,
    ]);
  }
  void setMobileNotificationCategoryAsync('local_chat_reply', [foregroundReplyAction]);
  const taskActionOptions = { opensAppToForeground: true, isAuthenticationRequired: true };
  void setMobileNotificationCategoryAsync('task_management', [
    ...TASK_LIFECYCLE_ACTIONS.map(action => ({ ...action, options: taskActionOptions })),
    ...(Platform.OS === 'ios' ? [{ identifier: 'continue_task', buttonTitle: 'Continue', options: taskActionOptions }] : []),
  ]);
  void setMobileNotificationCategoryAsync('task_actions', [replyAction]);
  void setMobileNotificationCategoryAsync('todo_actions', [replyAction]);
}
