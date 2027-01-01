import { createDesktopPublicApiClient } from '../lib/publicApiClient';

export type UserNotificationPreferences = {
  notificationsFromICs: boolean;
  notificationsFromManagers: boolean;
  crossAgentCommunication: boolean;
  taskCreated: boolean;
  taskCompleted: boolean;
  taskUpdates: boolean;
  todoCompleted: boolean;
  todoCancelled: boolean;
  approvals: boolean;
  clarifications: boolean;
  chatReplies: boolean;
  taskReassigned: boolean;
  handoffFailures: boolean;
  handoffSettled: boolean;
  stalledChats: boolean;
  reviews: boolean;
  teamInvitations: boolean;
  employeeHealth: boolean;
  pipelineHealth: boolean;
  hostHealth: boolean;
  emailNotifications: boolean;
};

export const DEFAULT_USER_NOTIFICATION_PREFERENCES: UserNotificationPreferences = {
  notificationsFromICs: true,
  notificationsFromManagers: true,
  crossAgentCommunication: false,
  taskCreated: false,
  taskCompleted: true,
  taskUpdates: false,
  todoCompleted: true,
  todoCancelled: false,
  approvals: true,
  clarifications: true,
  chatReplies: false,
  taskReassigned: false,
  handoffFailures: false,
  handoffSettled: false,
  stalledChats: false,
  reviews: true,
  teamInvitations: false,
  employeeHealth: false,
  pipelineHealth: false,
  hostHealth: false,
  emailNotifications: false,
};

const client = createDesktopPublicApiClient();
export const pipelinePreferenceKey = ['pipeline-notification-preference'] as const;
export async function fetchPipelinePreference(): Promise<boolean> {
  const response = await client.invoke('/users/me/push/preferences', {});
  return response?.preferences?.pipelineHealth === true;
}

let cachedPreferences: UserNotificationPreferences | null = null;
let preferencesRequest: Promise<UserNotificationPreferences> | null = null;

export const cacheUserNotificationPreferences = (
  value: Partial<UserNotificationPreferences> | null | undefined
): UserNotificationPreferences => {
  cachedPreferences = {
    ...DEFAULT_USER_NOTIFICATION_PREFERENCES,
    ...(value ?? {}),
    // Missing legacy values must remain deny-by-default.
    emailNotifications: value?.emailNotifications === true,
  };
  return cachedPreferences;
};

export const getUserNotificationPreferences = async (): Promise<UserNotificationPreferences> => {
  if (cachedPreferences) return cachedPreferences;
  if (!preferencesRequest) {
    preferencesRequest = (async () => {
      try {
        const response = await client.invoke('/users/me/push/preferences', {});
        return cachedPreferences ?? cacheUserNotificationPreferences(response?.preferences);
      } catch {
        return cachedPreferences ?? cacheUserNotificationPreferences(null);
      } finally {
        preferencesRequest = null;
      }
    })();
  }
  return preferencesRequest;
};
