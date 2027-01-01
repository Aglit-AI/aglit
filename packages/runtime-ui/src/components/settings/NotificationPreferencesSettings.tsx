import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import {
  DEFAULT_USER_NOTIFICATION_PREFERENCES,
  type UserNotificationPreferences,
  cacheUserNotificationPreferences,
  pipelinePreferenceKey,
} from '../../config/notificationPreferences';
import { createDesktopPublicApiClient } from '../../lib/publicApiClient';
import {
  enableWebPushNotifications,
  getWebPushPermission,
} from '../../hooks/useWebPushNotifications';

const PUSH_NOTIFICATION_PREFERENCE_OPTIONS: Array<{
  key: keyof UserNotificationPreferences;
  label: string;
  description: string;
}> = [
  {
    key: 'notificationsFromICs',
    label: 'Notifications from individual contributors',
    description: 'Task and chat notifications from individual contributors.',
  },
  {
    key: 'notificationsFromManagers',
    label: 'Notifications from managers',
    description: 'Task and chat notifications from managers.',
  },
  {
    key: 'crossAgentCommunication',
    label: 'Communication between agents',
    description: 'Messages exchanged between agents.',
  },
  { key: 'stalledChats', label: 'Stopped work', description: 'Unfinished work stopped without an approval or question.' },
  { key: 'reviews', label: 'Ready for review', description: 'Finished work waiting for review.' },
  { key: 'teamInvitations', label: 'Team invitations', description: 'Invitations to join a team.' },
  { key: 'employeeHealth', label: 'Employee unavailable', description: 'A team employee has been unreachable for several minutes.' },
  { key: 'pipelineHealth', label: 'Pipeline notifications', description: 'Run results, release issues and automatic repairs.' },
  { key: 'hostHealth', label: 'Computer under pressure', description: 'Memory or load pressure may interrupt work.' },
  { key: 'taskCreated', label: 'Task created', description: 'When a new task is created.' },
  { key: 'taskCompleted', label: 'Task completed', description: 'Final task responses.' },
  { key: 'taskUpdates', label: 'Task updates', description: 'Non-final task status changes.' },
  { key: 'todoCompleted', label: 'Todo completed', description: 'Completed todos and proof.' },
  { key: 'todoCancelled', label: 'Todo cancelled', description: 'Cancelled todo records.' },
  { key: 'approvals', label: 'Approvals', description: 'Tool requests waiting for a decision.' },
  { key: 'clarifications', label: 'Input needed', description: 'Tasks waiting for your input.' },
  { key: 'chatReplies', label: 'Chat replies', description: 'Completed replies outside tasks.' },
  {
    key: 'emailNotifications',
    label: 'Email notifications',
    description: 'Email copies of responses that did not start from an email.',
  },
];

const settingsPublicApiClient = createDesktopPublicApiClient();

export function NotificationPreferencesSettings() {
  const queryClient = useQueryClient();
  const [preferences, setPreferences] = useState(DEFAULT_USER_NOTIFICATION_PREFERENCES);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [browserPermission, setBrowserPermission] = useState(getWebPushPermission);
  const [enablingBrowser, setEnablingBrowser] = useState(false);

  const enableBrowserNotifications = async () => {
    setEnablingBrowser(true);
    setError(null);
    try {
      setBrowserPermission(await enableWebPushNotifications());
    } catch (enableError) {
      console.warn('[WebPush] Failed to turn on browser notifications', {
        permission: getWebPushPermission(),
        status:
          enableError && typeof enableError === 'object' && 'status' in enableError
            ? enableError.status
            : undefined,
        error: enableError,
      });
      setBrowserPermission(getWebPushPermission());
      setError(
        enableError instanceof Error
          ? enableError.message
          : 'Unable to turn on browser notifications.'
      );
    } finally {
      setEnablingBrowser(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    void settingsPublicApiClient
      .invoke('/users/me/push/preferences', {})
      .then(response => {
        if (!cancelled && response?.preferences) {
          setPreferences(cacheUserNotificationPreferences(response.preferences));
        }
      })
      .catch(loadError => {
        if (!cancelled) {
          setError(
            loadError instanceof Error ? loadError.message : 'Unable to load notifications.'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const updatePreference = async (key: keyof UserNotificationPreferences, enabled: boolean) => {
    const previous = preferences;
    const next = { ...previous, [key]: enabled };
    setPreferences(next);
    setSaving(true);
    setError(null);
    try {
      const response = await settingsPublicApiClient.invoke('/users/me/push/preferences', {
        preferences: next,
      });
      if (response?.preferences) {
        setPreferences(cacheUserNotificationPreferences(response.preferences));
      }
      if (key === 'pipelineHealth') {
        void queryClient.invalidateQueries({ queryKey: pipelinePreferenceKey });
      }
    } catch (saveError) {
      setPreferences(previous);
      setError(saveError instanceof Error ? saveError.message : 'Unable to save notifications.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div data-testid="user-notification-preferences">
      {browserPermission === 'default' || browserPermission === 'denied' ? (
        <div className="flex items-center justify-between gap-4 border-b border-neutral-200 py-3">
          <span className="min-w-0">
            <span className="block text-sm font-medium text-neutral-900">
              Browser notifications
            </span>
            <span className="mt-0.5 block text-xs leading-5 text-neutral-600">
              {browserPermission === 'denied'
                ? 'Blocked for this site. Allow notifications in your browser settings.'
                : 'Get notified in this browser when Aglit is in the background.'}
            </span>
          </span>
          {browserPermission === 'default' ? (
            <button
              type="button"
              disabled={enablingBrowser}
              onClick={() => void enableBrowserNotifications()}
              className="shrink-0 rounded-full border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-900 disabled:opacity-60"
            >
              {enablingBrowser ? 'Turning on…' : 'Turn on'}
            </button>
          ) : null}
        </div>
      ) : null}
      {loading ? (
        <div className="flex justify-center py-10 text-neutral-600">
          <Loader2 size={18} className="animate-spin" aria-label="Loading notifications" />
        </div>
      ) : (
        <div className="divide-y divide-neutral-200">
          {PUSH_NOTIFICATION_PREFERENCE_OPTIONS.map(option => (
            <label
              key={option.key}
              className="flex cursor-pointer items-center justify-between gap-4 py-3"
            >
              <span className="min-w-0">
                <span className="block text-sm font-medium text-neutral-900">{option.label}</span>
                <span className="mt-0.5 block text-xs leading-5 text-neutral-600">
                  {option.description}
                </span>
              </span>
              <input
                type="checkbox"
                checked={preferences[option.key]}
                disabled={saving}
                onChange={event => void updatePreference(option.key, event.target.checked)}
                className="h-5 w-5 shrink-0 accent-black"
              />
            </label>
          ))}
        </div>
      )}
      {error ? <p role="alert" className="mt-3 text-xs text-red-700">{error}</p> : null}
    </div>
  );
}
