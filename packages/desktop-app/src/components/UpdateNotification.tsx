import React, { useEffect, useState } from 'react';

import { AlertCircle, CheckCircle, Download, RotateCw, X } from 'lucide-react';

export interface UpdateInfo {
  version: string;
  releaseNotes?: string;
  releaseName?: string;
  releaseDate?: string;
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
  onDownload?: () => void;
  onInstall?: () => void;
  autoClose?: boolean;
  duration?: number;
}

export const UpdateNotification: React.FC<UpdateNotificationProps> = ({
  type,
  updateInfo,
  progress,
  error,
  onClose,
  onDownload,
  onInstall,
  autoClose = false,
  duration = 10000,
}) => {
  const [isVisible, setIsVisible] = useState(true);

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
        return <RotateCw className="h-5 w-5 text-blue-600 animate-spin flex-shrink-0" />;
      case 'available':
        return <Download className="h-5 w-5 text-green-600 flex-shrink-0" />;
      case 'downloading':
        return <Download className="h-5 w-5 text-blue-600 flex-shrink-0" />;
      case 'downloaded':
        return <CheckCircle className="h-5 w-5 text-green-600 flex-shrink-0" />;
      case 'error':
        return <AlertCircle className="h-5 w-5 text-red-600 flex-shrink-0" />;
      default:
        return null;
    }
  };

  const getBgColor = () => {
    switch (type) {
      case 'checking':
        return 'bg-blue-50 border-blue-200';
      case 'available':
        return 'bg-green-50 border-green-200';
      case 'downloading':
        return 'bg-blue-50 border-blue-200';
      case 'downloaded':
        return 'bg-green-50 border-green-200';
      case 'error':
        return 'bg-red-50 border-red-200';
      default:
        return 'bg-gray-50 border-gray-200';
    }
  };

  const getTextColor = () => {
    switch (type) {
      case 'checking':
        return 'text-blue-800';
      case 'available':
        return 'text-green-800';
      case 'downloading':
        return 'text-blue-800';
      case 'downloaded':
        return 'text-green-800';
      case 'error':
        return 'text-red-800';
      default:
        return 'text-gray-800';
    }
  };

  const getTitle = () => {
    switch (type) {
      case 'checking':
        return 'Checking for Updates';
      case 'available':
        return `Update Available - v${updateInfo?.version}`;
      case 'downloading':
        return 'Downloading Update';
      case 'downloaded':
        return 'Update Ready';
      case 'error':
        return 'Update Error';
      default:
        return 'Update';
    }
  };

  const getMessage = () => {
    switch (type) {
      case 'checking':
        return 'Looking for the latest version...';
      case 'available':
        return updateInfo?.releaseNotes
          ? `${updateInfo.releaseNotes.substring(0, 100)}${updateInfo.releaseNotes.length > 100 ? '...' : ''}`
          : 'A new version is available for download.';
      case 'downloading':
        return progress
          ? `${Math.round(progress.percent)}% complete (${(progress.bytesPerSecond / 1024 / 1024).toFixed(1)} MB/s)`
          : 'Downloading the latest update...';
      case 'downloaded':
        return 'Update downloaded successfully. Restart to install.';
      case 'error':
        return error || 'An error occurred while checking for updates.';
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
          <div className="flex gap-2 mt-3">
            {type === 'available' && onDownload && (
              <button
                onClick={onDownload}
                className="px-3 py-1 bg-green-600 text-white text-sm rounded hover:bg-green-700 transition-colors"
              >
                Download
              </button>
            )}
            {type === 'downloaded' && onInstall && (
              <button
                onClick={onInstall}
                className="px-3 py-1 bg-green-600 text-white text-sm rounded hover:bg-green-700 transition-colors"
              >
                Restart & Install
              </button>
            )}
            {(type === 'available' || type === 'downloaded') && (
              <button
                onClick={onClose}
                className="px-3 py-1 bg-gray-200 text-gray-700 text-sm rounded hover:bg-gray-300 transition-colors"
              >
                Later
              </button>
            )}
          </div>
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
};

interface UpdateNotificationContainerProps {
  notifications: Array<{
    id: string;
    type: 'checking' | 'available' | 'downloading' | 'downloaded' | 'error';
    updateInfo?: UpdateInfo;
    progress?: UpdateProgress;
    error?: string;
  }>;
  onRemoveNotification: (id: string) => void;
  onDownload?: () => void;
  onInstall?: () => void;
}

export const UpdateNotificationContainer: React.FC<UpdateNotificationContainerProps> = ({
  notifications,
  onRemoveNotification,
  onDownload,
  onInstall,
}) => {
  if (notifications.length === 0) return null;

  return (
    <div className="fixed top-4 right-4 z-50 space-y-2">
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
};
