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
      shouldShowAlert: true,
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
      identifier: 'approve_all',
      buttonTitle: 'Autopilot',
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
        opensAppToForeground: true,
      },
      textInput: {
        submitButtonTitle: 'Send',
        placeholder: 'Type your reply...',
      },
    },
    {
      identifier: 'view',
      buttonTitle: 'View',
      options: {
        opensAppToForeground: true,
      },
    },
  ]);

  void Notifications.setNotificationCategoryAsync('session_reply_1', [
    {
      identifier: 'followup_1',
      buttonTitle: 'Follow-up',
      options: {
        opensAppToForeground: true,
      },
    },
    {
      identifier: 'view',
      buttonTitle: 'View',
      options: {
        opensAppToForeground: true,
      },
    },
  ]);

  void Notifications.setNotificationCategoryAsync('session_reply_2', [
    {
      identifier: 'followup_1',
      buttonTitle: 'Option 1',
      options: {
        opensAppToForeground: true,
      },
    },
    {
      identifier: 'followup_2',
      buttonTitle: 'Option 2',
      options: {
        opensAppToForeground: true,
      },
    },
    {
      identifier: 'view',
      buttonTitle: 'View',
      options: {
        opensAppToForeground: true,
      },
    },
  ]);

  void Notifications.setNotificationCategoryAsync('session_reply_3', [
    {
      identifier: 'followup_1',
      buttonTitle: 'Option 1',
      options: {
        opensAppToForeground: true,
      },
    },
    {
      identifier: 'followup_2',
      buttonTitle: 'Option 2',
      options: {
        opensAppToForeground: true,
      },
    },
    {
      identifier: 'followup_3',
      buttonTitle: 'Option 3',
      options: {
        opensAppToForeground: true,
      },
    },
    {
      identifier: 'view',
      buttonTitle: 'View',
      options: {
        opensAppToForeground: true,
      },
    },
  ]);
}
