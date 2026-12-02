import {
  ROUTED_NOTIFICATION_POLICIES, TASK_LIFECYCLE_ACTIONS,
  type RoutedNotificationPolicy, type RoutedNotificationSpecV1, type TaskNotificationSpecV1,
} from '@aglit-ai/types';

export type ClarificationNotificationSpecV1 = {
  version: 1;
  destination: 'chat';
  actions: [{ kind: 'reply'; label: string }];
  suggestedReplies: string[];
};

export function createClarificationNotificationSpec(
  choices: readonly string[] | undefined
): ClarificationNotificationSpecV1 | undefined {
  if (!choices?.length || choices.length > 4 ||
      new Set(choices.map(choice => choice.normalize('NFC'))).size !== choices.length) {
    return undefined;
  }
  if (choices.some(choice =>
    !choice || choice.trim() !== choice || /[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(choice) ||
    Buffer.byteLength(choice, 'utf8') > 48
  )) {
    return undefined;
  }
  return { version: 1, destination: 'chat', actions: [{ kind: 'reply', label: 'Reply' }], suggestedReplies: [...choices] };
}

export function createTaskNotificationSpec(
  taskId: string,
  sessionId: string | undefined
): TaskNotificationSpecV1 | undefined {
  if (!sessionId?.trim() || !/^[A-Za-z0-9._:-]{1,200}$/.test(taskId)) return undefined;
  return {
    version: 1,
    destination: 'task',
    actions: [
      ...TASK_LIFECYCLE_ACTIONS.map(({ identifier, buttonTitle }) => ({ kind: identifier, label: buttonTitle })),
      { kind: 'continue_task', label: 'Continue' },
    ],
  };
}

export function createRoutedNotificationSpec(policy: RoutedNotificationPolicy): RoutedNotificationSpecV1 {
  const { destination, actions } = ROUTED_NOTIFICATION_POLICIES[policy];
  return { version: 1, destination, actions: [...actions].map(action => ({ ...action })) };
}
