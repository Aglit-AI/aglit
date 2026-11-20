import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import type { PushNotificationAuditRecord, PushNotificationType } from '@aglit-ai/types';
import {
  DEFAULT_USER_NOTIFICATION_PREFERENCES,
  type UserNotificationPreferences,
  cacheUserNotificationPreferences,
} from '../../config/notificationPreferences';
import { createDesktopPublicApiClient } from '../../lib/publicApiClient';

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

const NOTIFICATION_AUDIT_OUTCOME_LABELS: Record<PushNotificationAuditRecord['outcome'], string> = {
  delivered: 'Delivered',
  partially_delivered: 'Partially delivered',
  failed: 'Failed',
  suppressed: 'Suppressed',
  no_devices: 'No devices',
};

const PUSH_NOTIFICATION_TYPES = new Set<PushNotificationType>([
  'sign_in_requested',
  'tool_approval_required',
  'task_clarification_required',
  'task_created',
  'task_updated',
  'session_completed',
  'session_error',
  'todo_completed',
  'todo_cancelled',
]);

export function NotificationPreferencesSettings() {
  const [preferences, setPreferences] = useState(DEFAULT_USER_NOTIFICATION_PREFERENCES);
  const [auditRecords, setAuditRecords] = useState<PushNotificationAuditRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [auditLoading, setAuditLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

  useEffect(() => {
    let cancelled = false;
    void settingsPublicApiClient
      .invoke('/users/me/push/notifications', {})
      .then(response => {
        if (!cancelled) {
          const records = (response?.notifications ?? []).flatMap(record => {
            if (!PUSH_NOTIFICATION_TYPES.has(record.type as PushNotificationType)) {
              return [];
            }
            return [
              {
                ...record,
                type: record.type as PushNotificationType,
                imageUrl: typeof record.imageUrl === 'string' ? record.imageUrl : null,
              },
            ];
          });
          setAuditRecords(records);
        }
      })
      .catch(loadError => {
        if (!cancelled) {
          setError(
            loadError instanceof Error ? loadError.message : 'Unable to load notification activity.'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setAuditLoading(false);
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
    } catch (saveError) {
      setPreferences(previous);
      setError(saveError instanceof Error ? saveError.message : 'Unable to save notifications.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div data-testid="user-notification-preferences">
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
      <div className="mt-6 border-t border-neutral-200 pt-5" data-testid="notification-audit-log">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-sm font-medium text-neutral-900">Recent notification activity</p>
            <p className="mt-1 text-xs leading-5 text-neutral-600">
              Delivery outcomes for your latest notifications. Device tokens are never stored here.
            </p>
          </div>
          <span className="rounded-full bg-neutral-100 px-2.5 py-1 text-[10px] font-medium text-neutral-700">
            {auditRecords.length}
          </span>
        </div>
        {auditLoading ? (
          <div className="flex justify-center py-8 text-neutral-600">
            <Loader2
              size={18}
              className="animate-spin"
              aria-label="Loading notification activity"
            />
          </div>
        ) : auditRecords.length === 0 ? (
          <p className="mt-4 rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-4 text-xs text-neutral-600">
            No notification delivery activity yet.
          </p>
        ) : (
          <div className="mt-4 space-y-2">
            {auditRecords.map(record => (
              <div
                key={record.id}
                className="rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-3"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate text-xs font-medium text-neutral-900">{record.title}</p>
                    <p className="mt-1 line-clamp-2 text-xs leading-5 text-neutral-600">
                      {record.body}
                    </p>
                  </div>
                  <span
                    className={`shrink-0 rounded-full px-2 py-1 text-[10px] font-medium ${
                      record.outcome === 'delivered'
                        ? 'bg-emerald-100 text-emerald-800'
                        : record.outcome === 'failed' || record.outcome === 'no_devices'
                          ? 'bg-red-100 text-red-800'
                          : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    {NOTIFICATION_AUDIT_OUTCOME_LABELS[record.outcome]}
                  </span>
                </div>
                <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-neutral-600">
                  <span>{new Date(record.createdAt).toLocaleString()}</span>
                  <span>{record.deliveredCount} delivered</span>
                  <span>{record.attempts.length} device attempts</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
