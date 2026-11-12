import { Platform } from 'react-native';

import * as Notifications from 'expo-notifications';
import { canPresentNativeTaskNotification, isNativeTaskNotification } from '../on-device-computer/taskNotifications';

let hasConfiguredMobileNotifications = false;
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

export function configureMobileNotificationSetup(): void {
  if (hasConfiguredMobileNotifications || Platform.OS === 'web') {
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

  void Notifications.setNotificationCategoryAsync('tool_approval', [
    {
      identifier: 'approve',
      buttonTitle: 'Approve',
      options: {
        opensAppToForeground: Platform.OS === 'ios',
      },
    },
    {
      identifier: 'reject',
      buttonTitle: 'Reject',
      options: {
        isDestructive: true,
        opensAppToForeground: Platform.OS === 'ios',
      },
    },
  ]);

  void Notifications.setNotificationCategoryAsync('session_reply', [
    {
      identifier: 'reply',
      buttonTitle: 'Reply',
      options: {
        opensAppToForeground: Platform.OS === 'ios',
      },
      textInput: {
        submitButtonTitle: 'Send',
        placeholder: 'Type your reply...',
      },
    },
  ]);

  void Notifications.setNotificationCategoryAsync('task_actions', [
    {
      identifier: 'reply',
      buttonTitle: 'Reply',
      options: {
        opensAppToForeground: false,
      },
      textInput: {
        submitButtonTitle: 'Send',
        placeholder: 'Type your reply...',
      },
    },
    {
      identifier: 'add_todo',
      buttonTitle: 'Add Todo',
      options: { opensAppToForeground: false },
      textInput: {
        submitButtonTitle: 'Add',
        placeholder: 'Add one or more todos…',
      },
    },
    {
      identifier: 'send_clarification',
      buttonTitle: 'Send Clarification',
      options: { opensAppToForeground: false },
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

  void Notifications.setNotificationCategoryAsync('todo_actions', [
    {
      identifier: 'reply',
      buttonTitle: 'Reply',
      options: {
        opensAppToForeground: false,
      },
      textInput: {
        submitButtonTitle: 'Send',
        placeholder: 'Type your reply...',
      },
    },
    {
      identifier: 'reopen_todo',
      buttonTitle: 'Reopen Todo',
      options: { opensAppToForeground: false },
      textInput: {
        submitButtonTitle: 'Reopen',
        placeholder: 'Reason required…',
      },
    },
    {
      identifier: 'add_todo',
      buttonTitle: 'Add Todo',
      options: { opensAppToForeground: false },
      textInput: {
        submitButtonTitle: 'Add',
        placeholder: 'Add one or more todos…',
      },
    },
    {
      identifier: 'send_clarification',
      buttonTitle: 'Send Clarification',
      options: { opensAppToForeground: false },
      textInput: {
        submitButtonTitle: 'Send',
        placeholder: 'Clarify what the agent should do…',
      },
    },
  ]);
}
