import { useTypedTranslation } from '@/i18n';

import { memo, useEffect, useState } from 'react';

import { AlertCircle, CheckCircle, Download, RotateCw, X } from 'lucide-react';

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

interface UpdateNotificationProps {
  type: 'checking' | 'available' | 'downloading' | 'downloaded' | 'error';
  updateInfo?: UpdateInfo;
  progress?: UpdateProgress;
  error?: string;
  onClose: () => void;
  onDownload?: () => Promise<{ success: boolean; error?: string } | void>;
  onInstall?: () => Promise<{ success: boolean; error?: string } | void>;
  autoClose?: boolean;
  duration?: number;
}

const UpdateNotification = memo(function UpdateNotification({
  type,
  updateInfo,
  progress,
  error,
  onClose,
  onDownload,
  onInstall,
  autoClose = false,
  duration = 10000,
}: UpdateNotificationProps) {
  const { t } = useTypedTranslation();
  const [isVisible, setIsVisible] = useState(true);
  const [isUpdating, setIsUpdating] = useState(false);

  useEffect(() => {
    if (autoClose && (type === 'checking' || type === 'error')) {
      const timer = setTimeout(() => {
        setIsVisible(false);
        setTimeout(onClose, 300); // Allow fade out animation
      }, duration);
      return () => clearTimeout(timer);
    }
  }, [autoClose, duration, onClose, type]);

  const getIcon = () => {
    switch (type) {
      case 'checking':
        return (
          <RotateCw className="h-5 w-5 text-blue-600 dark:text-blue-500 animate-spin flex-shrink-0" />
        );
      case 'available':
        return <Download className="h-5 w-5 text-green-600 dark:text-green-500 flex-shrink-0" />;
      case 'downloading':
        return <Download className="h-5 w-5 text-blue-600 dark:text-blue-500 flex-shrink-0" />;
      case 'downloaded':
        return <CheckCircle className="h-5 w-5 text-green-600 dark:text-green-500 flex-shrink-0" />;
      case 'error':
        return <AlertCircle className="h-5 w-5 text-red-600 dark:text-red-500 flex-shrink-0" />;
      default:
        return null;
    }
  };

  const getBgColor = () => {
    switch (type) {
      case 'checking':
        return 'bg-blue-500/20 border-blue-400/70 dark:bg-blue-900/60 dark:border-blue-500/60';
      case 'available':
        return 'bg-gray-50 border-green-300/50 dark:bg-neutral-800 dark:border-green-700/30';
      case 'downloading':
        return 'bg-blue-50 border-blue-300/60 dark:bg-blue-900/40 dark:border-blue-500/40';
      case 'downloaded':
        return 'bg-gray-50 border-green-300/50 dark:bg-neutral-800 dark:border-green-700/30';
      case 'error':
        return 'bg-gray-50 border-red-300/50 dark:bg-neutral-800 dark:border-red-700/30';
      default:
        return 'bg-gray-50 border-gray-300/50 dark:bg-neutral-800 dark:border-gray-700/30';
    }
  };

  const getTextColor = () => {
    switch (type) {
      case 'checking':
        return 'text-blue-900 dark:text-blue-200';
      case 'available':
        return 'text-gray-700 dark:text-gray-300';
      case 'downloading':
        return 'text-blue-900 dark:text-blue-200';
      case 'downloaded':
        return 'text-gray-700 dark:text-gray-300';
      case 'error':
        return 'text-gray-700 dark:text-gray-300';
      default:
        return 'text-gray-700 dark:text-gray-300';
    }
  };

  const getTitle = () => {
    switch (type) {
      case 'checking':
        return t('common.update.checkingForUpdates');
      case 'available':
        return t('common.update.updateAvailable', { version: updateInfo?.version });
      case 'downloading':
        return t('common.update.downloadingUpdate');
      case 'downloaded':
        return t('common.update.updateReady');
      case 'error':
        return t('common.update.updateError');
      default:
        return t('common.update.update');
    }
  };

  const stripHtmlTags = (html: string): string => {
    return html
      .replace(/<[^>]*>/g, '')
      .replace(/&nbsp;/g, ' ')
      .trim();
  };

  const getMessage = () => {
    switch (type) {
      case 'checking':
        return t('common.update.lookingForLatest');
      case 'available':
        if (updateInfo?.releaseNotes) {
          const cleanNotes = stripHtmlTags(updateInfo.releaseNotes);
          return `${cleanNotes.substring(0, 100)}${cleanNotes.length > 100 ? '...' : ''}`;
        }
        return t('common.update.newVersionAvailable');
      case 'downloading':
        return progress
          ? t('common.update.downloadProgress', {
              percent: Math.round(progress.percent),
              speed: (progress.bytesPerSecond / 1024 / 1024).toFixed(1),
            })
          : t('common.update.downloadingLatest');
      case 'downloaded':
        return t('common.update.downloadedSuccessfully');
      case 'error':
        return error || t('common.update.errorOccurred');
      default:
        return '';
    }
  };

  const formatBytes = (bytes: number) => {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  };

  return (
    <div
      className={`${getBgColor()} border rounded-lg p-4 shadow-lg min-w-80 max-w-md transition-opacity duration-300 ${isVisible ? 'opacity-100' : 'opacity-0'}`}
    >
      <div className="flex items-start gap-3">
        {getIcon()}
        <div className="flex-1 min-w-0">
          <p className={`text-sm font-medium ${getTextColor()}`}>{getTitle()}</p>
          <p className={`text-sm mt-1 ${getTextColor().replace('800', '700')}`}>{getMessage()}</p>

          {/* Progress bar for downloading */}
          {type === 'downloading' && progress && (
            <div className="mt-3">
              <div className="w-full bg-blue-200 rounded-full h-2">
                <div
                  className="bg-blue-600 h-2 rounded-full transition-all duration-300"
                  style={{ width: `${progress.percent}%` }}
                />
              </div>
              <div className="flex justify-between text-xs text-blue-600 mt-1">
                <span>{formatBytes(progress.transferred)}</span>
                <span>{formatBytes(progress.total)}</span>
              </div>
            </div>
          )}

          {/* Action buttons */}
          {(type === 'available' || type === 'downloaded') && (
            <div className="flex gap-2 mt-3">
              {type === 'available' && onDownload && (
                <button
                  disabled={isUpdating}
                  onClick={async () => {
                    setIsUpdating(true);
                    const result = await onDownload();
                    if (result && !result.success) {
                      console.error('Failed to download update:', result.error);
                      setIsUpdating(false);
                    }
                  }}
                  className={`px-3 py-1 bg-green-600 text-white text-sm rounded hover:bg-green-700 transition-colors flex items-center gap-2 ${isUpdating ? 'opacity-75 cursor-not-allowed' : ''}`}
                >
                  {isUpdating && <RotateCw className="h-3 w-3 animate-spin" />}
                  {isUpdating ? t('common.update.starting') : t('common.update.download')}
                </button>
              )}
              {type === 'downloaded' && onInstall && (
                <button
                  disabled={isUpdating}
                  onClick={async () => {
                    setIsUpdating(true);
                    const result = await onInstall();
                    if (result && !result.success) {
                      console.error('Failed to install update:', result.error);
                      setIsUpdating(false);
                    }
                  }}
                  className={`px-3 py-1 bg-green-600 text-white text-sm rounded hover:bg-green-700 transition-colors flex items-center gap-2 ${isUpdating ? 'opacity-75 cursor-not-allowed' : ''}`}
                >
                  {isUpdating && <RotateCw className="h-3 w-3 animate-spin" />}
                  {isUpdating
                    ? t('common.update.restarting')
                    : t('common.update.restartAndInstall')}
                </button>
              )}
              <button
                onClick={onClose}
                disabled={isUpdating}
                className="px-3 py-1 bg-gray-200 dark:bg-gray-600 text-gray-700 dark:text-gray-200 text-sm rounded hover:bg-gray-300 dark:hover:bg-gray-500 transition-colors"
              >
                {t('common.update.later')}
              </button>
            </div>
          )}
        </div>

        {/* Close button */}
        <button
          onClick={onClose}
          className={`${getTextColor().replace('800', '400')} hover:${getTextColor().replace('800', '600')} flex-shrink-0`}
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
});

interface UpdateNotificationContainerProps {
  notifications: Array<{
    id: string;
    type: 'checking' | 'available' | 'downloading' | 'downloaded' | 'error';
    updateInfo?: UpdateInfo;
    progress?: UpdateProgress;
    error?: string;
  }>;
  onRemoveNotification: (id: string) => void;
  onDownload?: () => Promise<{ success: boolean; error?: string } | void>;
  onInstall?: () => Promise<{ success: boolean; error?: string } | void>;
}

export const UpdateNotificationContainer = memo(function UpdateNotificationContainer({
  notifications,
  onRemoveNotification,
  onDownload,
  onInstall,
}: UpdateNotificationContainerProps) {
  if (notifications.length === 0) return null;

  return (
    <div className="fixed bottom-10 right-6 z-50 space-y-2">
      {notifications.map(notification => (
        <UpdateNotification
          key={notification.id}
          type={notification.type}
          updateInfo={notification.updateInfo}
          progress={notification.progress}
          error={notification.error}
          onClose={() => onRemoveNotification(notification.id)}
          onDownload={onDownload}
          onInstall={onInstall}
          autoClose={notification.type === 'checking' || notification.type === 'error'}
        />
      ))}
    </div>
  );
});
