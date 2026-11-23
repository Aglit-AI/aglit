import { Platform } from 'react-native';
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

  void setMobileNotificationCategoryAsync('notification_open', [
    {
      identifier: 'view_notification',
      buttonTitle: 'Open Aglit',
      options: { opensAppToForeground: true },
    },
  ]);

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
  void setMobileNotificationCategoryAsync('tool_approval', approvalActions);
  void setMobileNotificationCategoryAsync('tool_approval_resource', [
    { identifier: 'open_approval_resource', buttonTitle: 'Open resource', options: { opensAppToForeground: true, isAuthenticationRequired: true } },
    ...approvalActions,
  ]);

  // Old native shells must keep their foreground fallback until rebuilt with
  // the response-completion handoff; otherwise iOS can suspend a reply mid-send.
  const replyOpensApp = Platform.OS === 'android' ? !androidBackgroundRepliesReady :
    Platform.OS !== 'ios' || !SharedKeychainModule?.pendingNotificationActions ||
    !SharedKeychainModule.notificationApprovalDeadline || !SharedKeychainModule.finishNotificationApproval;
  const replyOptions = {
    opensAppToForeground: replyOpensApp,
    isAuthenticationRequired: !replyOpensApp,
  };
  void setMobileNotificationCategoryAsync('session_reply', [
    {
      identifier: 'reply',
      buttonTitle: 'Reply',
      options: replyOptions,
      textInput: {
        submitButtonTitle: 'Send',
        placeholder: 'Type your reply...',
      },
    },
  ]);

  void setMobileNotificationCategoryAsync('task_actions', [
    {
      identifier: 'reply',
      buttonTitle: 'Reply',
      options: replyOptions,
      textInput: {
        submitButtonTitle: 'Send',
        placeholder: 'Type your reply...',
      },
    },
    {
      identifier: 'add_todo',
      buttonTitle: 'Add Todo',
      options: { opensAppToForeground: true },
      textInput: {
        submitButtonTitle: 'Add',
        placeholder: 'Add one or more todos…',
      },
    },
    {
      identifier: 'send_clarification',
      buttonTitle: 'Send Clarification',
      options: { opensAppToForeground: true },
      textInput: {
        submitButtonTitle: 'Send',
        placeholder: 'Clarify what the agent should do…',
      },
    },
    {
      identifier: 'view_session',
      buttonTitle: 'View Session',
      options: { opensAppToForeground: true },
    },
  ]);

  void setMobileNotificationCategoryAsync('todo_actions', [
    {
      identifier: 'reply',
      buttonTitle: 'Reply',
      options: replyOptions,
      textInput: {
        submitButtonTitle: 'Send',
        placeholder: 'Type your reply...',
      },
    },
    {
      identifier: 'reopen_todo',
      buttonTitle: 'Reopen Todo',
      options: { opensAppToForeground: true },
      textInput: {
        submitButtonTitle: 'Reopen',
        placeholder: 'Reason required…',
      },
    },
    {
      identifier: 'add_todo',
      buttonTitle: 'Add Todo',
      options: { opensAppToForeground: true },
      textInput: {
        submitButtonTitle: 'Add',
        placeholder: 'Add one or more todos…',
      },
    },
    {
      identifier: 'send_clarification',
      buttonTitle: 'Send Clarification',
      options: { opensAppToForeground: true },
      textInput: {
        submitButtonTitle: 'Send',
        placeholder: 'Clarify what the agent should do…',
      },
    },
  ]);
}
