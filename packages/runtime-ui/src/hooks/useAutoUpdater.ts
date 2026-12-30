import { useCallback, useEffect, useState } from 'react';

import analyticsService from '../analytics';

export interface UpdateInfo {
  version: string;
  releaseNotes?: string;
  releaseName?: string;
  releaseDate?: string;
  isRequired?: boolean;
}

export interface UpdateProgress {
  bytesPerSecond: number;
  percent: number;
  transferred: number;
  total: number;
}

interface UpdateNotification {
  id: string;
  type: 'checking' | 'available' | 'downloading' | 'downloaded' | 'error';
  updateInfo?: UpdateInfo;
  progress?: UpdateProgress;
  error?: string;
}

interface UpdateStatus {
  isChecking: boolean;
  updateDownloaded: boolean;
  isDownloading: boolean;
  version?: string;
  isRequired?: boolean;
}

interface UseAutoUpdaterOptions {
  emitAnalytics?: boolean;
  analyticsSource?: string;
}

interface UpdaterCommandResult {
  success: boolean;
  error?: string;
}

const createUpdateNotificationId = (): string =>
  `update-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;

const normalizeAnalyticsError = (error: unknown): string => {
  if (typeof error === 'string') {
    return error.slice(0, 200);
  }
  if (error instanceof Error) {
    return error.message.slice(0, 200);
  }
  return 'Unknown error';
};

const createInitialDownloadProgress = (): UpdateProgress => ({
  bytesPerSecond: 0,
  percent: 0,
  transferred: 0,
  total: 0,
});

const UPDATE_NOTIFICATION_DEDUPE_GROUPS: Record<
  UpdateNotification['type'],
  UpdateNotification['type'][]
> = {
  checking: ['checking'],
  available: ['available', 'downloading', 'downloaded'],
  downloading: ['available', 'downloading', 'downloaded'],
  downloaded: ['available', 'downloading', 'downloaded'],
  error: [],
};

export const useAutoUpdater = (options: UseAutoUpdaterOptions = {}) => {
  const { emitAnalytics = false, analyticsSource = 'unknown' } = options;
  const [notifications, setNotifications] = useState<UpdateNotification[]>([]);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus>({
    isChecking: false,
    updateDownloaded: false,
    isDownloading: false,
  });

  // Setup-only Electron windows intentionally expose no updater capability.
  // Admit the complete updater contract before registering any native listener.
  const updaterApi = typeof window !== 'undefined' ? window.electronAPI?.updater : undefined;
  const isElectron = Boolean(updaterApi && ([
    'checkForUpdates', 'downloadUpdate', 'installUpdate', 'getStatus',
    'onUpdateChecking', 'onUpdateAvailable', 'onUpdateNotAvailable',
    'onDownloadProgress', 'onUpdateDownloaded', 'onUpdateError',
  ] as const).every(method => typeof updaterApi[method] === 'function'));

  const addNotification = useCallback((notification: Omit<UpdateNotification, 'id'>) => {
    const id = createUpdateNotificationId();
    setNotifications(prev => {
      const dedupeTypes = UPDATE_NOTIFICATION_DEDUPE_GROUPS[notification.type] ?? [];
      const filtered =
        dedupeTypes.length > 0 ? prev.filter(n => !dedupeTypes.includes(n.type)) : prev;
      return [...filtered, { ...notification, id }];
    });
    return id;
  }, []);

  const removeNotification = useCallback((id: string) => {
    setNotifications(prev => prev.filter(n => n.id !== id));
  }, []);

  const clearNotifications = useCallback(() => {
    setNotifications([]);
  }, []);

  const trackUpdateEvent = useCallback(
    (eventName: string, data?: Record<string, unknown>) => {
      if (!emitAnalytics) {
        return;
      }
      analyticsService.trackEvent(eventName, {
        source: analyticsSource,
        ...data,
      });
    },
    [emitAnalytics, analyticsSource]
  );

  // API methods
  const checkForUpdates = useCallback(async () => {
    trackUpdateEvent('app_update_check_requested');

    if (!isElectron) {
      console.warn('Auto-updater only available in Electron context');
      trackUpdateEvent('app_update_check_request_failed', {
        reason: 'not_electron_context',
      });
      return { success: false, error: 'Not available in web context' };
    }

    try {
      const result = (await window.electronAPI.updater.checkForUpdates()) as UpdaterCommandResult;
      if (!result.success) {
        trackUpdateEvent('app_update_check_request_failed', {
          error: normalizeAnalyticsError(result.error),
        });
      }
      return result;
    } catch (error) {
      console.error('Failed to check for updates:', error);
      trackUpdateEvent('app_update_check_request_failed', {
        error: normalizeAnalyticsError(error),
      });
      return {
        success: false,
        error: normalizeAnalyticsError(error),
      };
    }
  }, [isElectron, trackUpdateEvent]);

  const downloadUpdate = useCallback(async () => {
    trackUpdateEvent('app_update_download_requested', {
      current_known_version: updateStatus.version,
      is_required: updateStatus.isRequired ? 1 : 0,
    });

    if (!isElectron) {
      console.warn('Auto-updater only available in Electron context');
      trackUpdateEvent('app_update_download_request_failed', {
        reason: 'not_electron_context',
      });
      return { success: false, error: 'Not available in web context' };
    }

    setUpdateStatus(prev => ({ ...prev, isDownloading: true }));
    // Immediately flip any "available" notification into a "downloading" state so the UI shows
    // a progress bar even if the backend takes a moment to emit progress events.
    setNotifications(prev => {
      let convertedAvailable = false;
      const updated = prev.map(n => {
        if (n.type !== 'available') {
          return n;
        }
        convertedAvailable = true;
        return {
          ...n,
          type: 'downloading' as const,
          progress: n.progress ?? createInitialDownloadProgress(),
        };
      });

      if (convertedAvailable || updated.some(n => n.type === 'downloading')) {
        return updated;
      }

      return [
        ...updated,
        {
          id: createUpdateNotificationId(),
          type: 'downloading',
          progress: createInitialDownloadProgress(),
        },
      ];
    });

    try {
      const result = (await window.electronAPI.updater.downloadUpdate()) as UpdaterCommandResult;
      if (!result.success) {
        trackUpdateEvent('app_update_download_request_failed', {
          error: normalizeAnalyticsError(result.error),
        });
      }
      return result;
    } catch (error) {
      console.error('Failed to download update:', error);
      setUpdateStatus(prev => ({ ...prev, isDownloading: false }));
      trackUpdateEvent('app_update_download_request_failed', {
        error: normalizeAnalyticsError(error),
      });
      return {
        success: false,
        error: normalizeAnalyticsError(error),
      };
    }
  }, [isElectron, trackUpdateEvent, updateStatus.isRequired, updateStatus.version]);

  const installUpdate = useCallback(async () => {
    console.log('[useAutoUpdater] installUpdate called, isElectron:', isElectron);
    trackUpdateEvent('app_update_install_requested', {
      current_known_version: updateStatus.version,
    });

    // Double-check electronAPI availability at call time
    const electronAPI = typeof window !== 'undefined' ? window.electronAPI : null;
    if (!isElectron || !electronAPI || !electronAPI.updater) {
      console.error('[useAutoUpdater] electronAPI or updater not available at call time');
      trackUpdateEvent('app_update_install_request_failed', {
        reason: 'electron_api_unavailable',
      });
      return { success: false, error: 'Electron API not available' };
    }

    try {
      console.log('[useAutoUpdater] Calling window.electronAPI.updater.installUpdate()...');
      const result = (await electronAPI.updater.installUpdate()) as UpdaterCommandResult;
      console.log('[useAutoUpdater] installUpdate result:', result);
      if (!result.success) {
        trackUpdateEvent('app_update_install_request_failed', {
          error: normalizeAnalyticsError(result.error),
        });
      }
      return result;
    } catch (error) {
      console.error('[useAutoUpdater] Failed to install update:', error);
      trackUpdateEvent('app_update_install_request_failed', {
        error: normalizeAnalyticsError(error),
      });
      return {
        success: false,
        error: normalizeAnalyticsError(error),
      };
    }
  }, [isElectron, trackUpdateEvent, updateStatus.version]);

  const getStatus = useCallback(async () => {
    if (!isElectron) {
      return { success: false, error: 'Not available in web context' };
    }

    try {
      return await window.electronAPI.updater.getStatus();
    } catch (error) {
      console.error('Failed to get update status:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }, [isElectron]);

  // Set up event listeners
  useEffect(() => {
    if (!isElectron) return;

    const { updater } = window.electronAPI;
    const cleanupCallbacks: Array<() => void> = [];
    const trackCleanup = (cleanup?: (() => void) | void) => {
      if (typeof cleanup === 'function') {
        cleanupCallbacks.push(cleanup);
      }
    };

    // Update checking
    trackCleanup(
      updater.onUpdateChecking(() => {
        addNotification({
          type: 'checking',
        });
        setUpdateStatus(prev => ({ ...prev, isChecking: true }));
        trackUpdateEvent('app_update_checking');
      })
    );

    // Update available
    trackCleanup(
      updater.onUpdateAvailable((updateInfo: UpdateInfo) => {
        addNotification({
          type: 'available',
          updateInfo,
        });
        setUpdateStatus(prev => ({
          ...prev,
          isChecking: false,
          version: updateInfo.version,
          isRequired: updateInfo.isRequired,
        }));
        trackUpdateEvent('app_update_available', {
          version: updateInfo.version,
          is_required: updateInfo.isRequired ? 1 : 0,
        });
      })
    );

    // Update not available
    trackCleanup(
      updater.onUpdateNotAvailable(() => {
        setUpdateStatus(prev => ({
          ...prev,
          isChecking: false,
          isDownloading: false,
          updateDownloaded: false,
          version: undefined,
        }));
        setNotifications(prev =>
          prev.filter(
            notification =>
              notification.type !== 'available' &&
              notification.type !== 'downloading' &&
              notification.type !== 'downloaded'
          )
        );
        // Don't show notification for "no update available" to avoid spam
        trackUpdateEvent('app_update_not_available');
      })
    );

    // Download progress
    trackCleanup(
      updater.onDownloadProgress((progress: UpdateProgress) => {
        setNotifications(prev => {
          let updatedAny = false;
          const updated = prev.map(n => {
            if (n.type === 'downloading') {
              updatedAny = true;
              return { ...n, progress };
            }
            if (n.type === 'available') {
              updatedAny = true;
              return { ...n, type: 'downloading' as const, progress };
            }
            return n;
          });

          if (updatedAny) {
            return updated;
          }

          return [
            ...updated,
            {
              id: createUpdateNotificationId(),
              type: 'downloading',
              progress,
            },
          ];
        });
        setUpdateStatus(prev => ({ ...prev, isDownloading: true }));
      })
    );

    // Update downloaded
    trackCleanup(
      updater.onUpdateDownloaded((updateInfo: UpdateInfo) => {
        setNotifications(prev => {
          // Check if there's already a downloading notification to convert
          const hasDownloading = prev.some(n => n.type === 'downloading');
          if (hasDownloading) {
            // Convert the downloading notification to downloaded
            return prev.map(n =>
              n.type === 'downloading' ? { ...n, type: 'downloaded', updateInfo } : n
            );
          } else {
            // No downloading notification (e.g., app restarted with cached update)
            // Remove any stale available notifications and add a fresh downloaded one
            const filtered = prev.filter(n => n.type !== 'available');
            const id = createUpdateNotificationId();
            return [...filtered, { id, type: 'downloaded' as const, updateInfo }];
          }
        });
        setUpdateStatus(prev => ({
          ...prev,
          updateDownloaded: true,
          isDownloading: false,
        }));
        trackUpdateEvent('app_update_downloaded', {
          version: updateInfo.version,
          is_required: updateInfo.isRequired ? 1 : 0,
        });
      })
    );

    // Update error
    trackCleanup(
      updater.onUpdateError((error: { message: string }) => {
        addNotification({
          type: 'error',
          error: error.message,
        });
        setUpdateStatus(prev => ({
          ...prev,
          isChecking: false,
          isDownloading: false,
          updateDownloaded: false,
        }));
        trackUpdateEvent('app_update_error', {
          error: normalizeAnalyticsError(error.message),
        });
      })
    );

    // Cleanup listeners on unmount
    return () => {
      cleanupCallbacks.forEach(callback => {
        try {
          callback();
        } catch {
          // Ignore cleanup errors.
        }
      });
    };
  }, [isElectron, addNotification, trackUpdateEvent]);

  // Get initial status
  useEffect(() => {
    if (!isElectron) return;

    getStatus().then(result => {
      if (result.success && result.data) {
        const statusData = result.data as UpdateStatus & { isDownloading?: boolean };
        setUpdateStatus({
          ...statusData,
          isDownloading: Boolean(statusData.isDownloading),
        });
      }
    });
  }, [isElectron, getStatus]);

  return {
    // State
    notifications,
    updateStatus,
    isElectron,

    // Actions
    checkForUpdates,
    downloadUpdate,
    installUpdate,
    getStatus,

    // Notification management
    removeNotification,
    clearNotifications,
    addNotification,
  };
};
