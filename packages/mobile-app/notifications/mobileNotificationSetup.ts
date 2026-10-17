import { NativeModules, Platform } from 'react-native';

import * as Crypto from 'expo-crypto';
import * as Notifications from 'expo-notifications';

let hasConfiguredMobileNotifications = false;
const foregroundPresentationTokens = new Set<string>();
const privatePushFallback = 'Open Aglit to view this notification.';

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

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

const foregroundVerifier = NativeModules.SharedKeychainModule as
  | { verifyForegroundNotification(data: Record<string, unknown>): Promise<Record<string, unknown> | null> }
  | undefined;

export function configureMobileNotificationSetup(): void {
  if (hasConfiguredMobileNotifications || Platform.OS === 'web') {
    return;
  }
  hasConfiguredMobileNotifications = true;

  Notifications.setNotificationHandler({
    handleNotification: async notification => {
      if (Platform.OS !== 'ios') return visibleNotification;
      const content = notification.request.content;
      const data = content.data;
      const localToken = data?._aglitForegroundPresentationToken;
      if (typeof localToken === 'string') {
        if (!foregroundPresentationTokens.delete(localToken)) return hiddenNotification;
        return visibleNotification;
      }
      if (!data?.encryptedPayload) return visibleNotification;

      // An already transformed alert has its private text from the service
      // extension. Only the raw APNs fallback needs a second presentation path.
      if (nonEmptyString(content.body) !== privatePushFallback &&
          nonEmptyString(content.body) !== null) return visibleNotification;

      void (async () => {
        try {
          const verified = await foregroundVerifier?.verifyForegroundNotification(data);
          const body = nonEmptyString(verified?.message) ?? nonEmptyString(verified?.body) ??
            nonEmptyString(verified?.toolReason) ?? nonEmptyString(verified?.actionLabel);
          if (!verified || !body) return;
          const token = Crypto.randomUUID();
          foregroundPresentationTokens.add(token);
          setTimeout(() => foregroundPresentationTokens.delete(token), 60_000);
          await Notifications.scheduleNotificationAsync({
            content: {
              title: nonEmptyString(verified.title) ?? 'Aglit AI',
              body,
              subtitle: nonEmptyString(verified.subtitle) ?? undefined,
              categoryIdentifier: nonEmptyString(verified.category) ?? undefined,
              data: {
                encryptedPayload: data.encryptedPayload,
                _aglitForegroundPresentationToken: token,
              },
            },
            trigger: null,
          });
        } catch {
          // A failed verification or presentation must not expose outer fields.
        }
      })();
      return hiddenNotification;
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
