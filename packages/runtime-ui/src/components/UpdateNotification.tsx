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
        return <RotateCw className="h-5 w-5 animate-spin flex-shrink-0 text-white" />;
      case 'available':
        return <Download className="h-5 w-5 flex-shrink-0 text-white" />;
      case 'downloading':
        return <Download className="h-5 w-5 flex-shrink-0 text-white" />;
      case 'downloaded':
        return <CheckCircle className="h-5 w-5 flex-shrink-0 text-white" />;
      case 'error':
        return <AlertCircle className="h-5 w-5 flex-shrink-0 text-white" />;
      default:
        return null;
    }
  };

  const getBgColor = () => {
    return 'border-white/15 bg-neutral-950 text-white shadow-[0_18px_45px_rgba(15,23,42,0.24)]';
  };

  const getTextColor = () => {
    return 'text-white';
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
      data-aglit-toast="true"
      className={`${getBgColor()} rounded-lg p-4 min-w-80 max-w-md transition-opacity duration-300 ${isVisible ? 'opacity-100' : 'opacity-0'}`}
      style={{ backgroundColor: '#0a0a0a', color: '#ffffff' }}
    >
      <div className="flex items-start gap-3">
        {getIcon()}
        <div className="flex-1 min-w-0">
          <p className={`text-sm font-medium ${getTextColor()}`}>{getTitle()}</p>
          <p className="mt-1 text-sm text-white/75">{getMessage()}</p>

          {/* Progress bar for downloading */}
          {type === 'downloading' && progress && (
            <div className="mt-3">
              <div className="h-2 w-full rounded-full bg-white/20">
                <div
                  className="h-2 rounded-full bg-white transition-all duration-300"
                  style={{ width: `${progress.percent}%` }}
                />
              </div>
              <div className="mt-1 flex justify-between text-xs text-white/65">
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
                  className={`flex items-center gap-2 rounded bg-white px-3 py-1 text-sm font-medium text-neutral-950 transition-colors hover:bg-white/85 ${isUpdating ? 'cursor-not-allowed opacity-75' : ''}`}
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
                  className={`flex items-center gap-2 rounded bg-white px-3 py-1 text-sm font-medium text-neutral-950 transition-colors hover:bg-white/85 ${isUpdating ? 'cursor-not-allowed opacity-75' : ''}`}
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
                className="rounded border border-[var(--aglit-color-border)] px-3 py-1 text-sm text-white/80 transition-colors hover:bg-white/10 hover:text-white"
              >
                {t('common.update.later')}
              </button>
            </div>
          )}
        </div>

        {/* Close button */}
        <button onClick={onClose} className="flex-shrink-0 text-white/70 hover:text-white">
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
