import { Platform } from 'react-native';

import * as Notifications from 'expo-notifications';

let hasConfiguredMobileNotifications = false;

export function configureMobileNotificationSetup(): void {
  if (hasConfiguredMobileNotifications || Platform.OS === 'web') {
    return;
  }
  hasConfiguredMobileNotifications = true;

  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldPlaySound: false,
      shouldSetBadge: false,
      shouldShowBanner: true,
      shouldShowList: true,
    }),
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
        opensAppToForeground: false,
      },
    },
    {
      identifier: 'reject',
      buttonTitle: 'Reject',
      options: {
        isDestructive: true,
        opensAppToForeground: false,
      },
    },
  ]);

  void Notifications.setNotificationCategoryAsync('session_reply', [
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
