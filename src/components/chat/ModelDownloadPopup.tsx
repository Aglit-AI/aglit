import React, { useEffect, useState } from 'react';
import { useChatRouter } from '../../router/chat-router';
import { DownloadProgress, ModelStatus } from '../../router/chat-router';

interface ModelDownloadPopupProps {
  modelId: string;
  isOpen: boolean;
  onClose: () => void;
  onDownloadComplete: () => void;
}

export function ModelDownloadPopup({ 
  modelId, 
  isOpen, 
  onClose, 
  onDownloadComplete 
}: ModelDownloadPopupProps) {
  const chatRouter = useChatRouter();
  const [modelStatus, setModelStatus] = useState<ModelStatus | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<DownloadProgress | null>(null);
  const [isDownloading, setIsDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen && modelId) {
      checkModelStatus();
    }
  }, [isOpen, modelId]);

  useEffect(() => {
    if (isOpen && modelId) {
      // Subscribe to download progress updates
      const unsubscribe = chatRouter.subscribeToProgress(modelId, (progress) => {
        setDownloadProgress(progress);
        
        if (progress.status === 'completed') {
          setIsDownloading(false);
          onDownloadComplete();
          onClose();
        } else if (progress.status === 'error') {
          setIsDownloading(false);
          setError(progress.message);
        }
      });

      return unsubscribe;
    }
  }, [isOpen, modelId, onDownloadComplete, onClose]);

  const checkModelStatus = async () => {
    try {
      const status = await chatRouter.checkModelStatus(modelId);
      setModelStatus(status);
      
      if (status.isInstalled) {
        onDownloadComplete();
        onClose();
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Failed to check model status');
    }
  };

  const handleDownload = async () => {
    try {
      setIsDownloading(true);
      setError(null);
      
      await chatRouter.downloadModel(modelId);
    } catch (error) {
      setIsDownloading(false);
      setError(error instanceof Error ? error.message : 'Download failed');
    }
  };

  const handleRetry = () => {
    setError(null);
    handleDownload();
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
      <div className="bg-white rounded-lg p-6 max-w-md w-full mx-4">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-semibold">Model Download</h3>
          <button
            onClick={onClose}
            className="text-gray-400 hover:text-gray-600"
            disabled={isDownloading}
          >
            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {modelStatus && (
          <div className="mb-4">
            <div className="flex items-center space-x-3 mb-3">
              <div className="w-3 h-3 rounded-full bg-blue-500"></div>
              <span className="font-medium">{modelStatus.name}</span>
              <span className="text-sm text-gray-500">({modelStatus.provider})</span>
            </div>
            
            {modelStatus.isInstalled ? (
              <div className="text-green-600 text-sm">
                ✓ Model is already installed and ready to use
              </div>
            ) : (
              <div className="text-amber-600 text-sm">
                ⚠ Model needs to be downloaded before use
              </div>
            )}
          </div>
        )}

        {downloadProgress && (
          <div className="mb-4">
            <div className="flex justify-between text-sm text-gray-600 mb-2">
              <span>{downloadProgress.message}</span>
              <span>{downloadProgress.progress}%</span>
            </div>
            <div className="w-full bg-gray-200 rounded-full h-2">
              <div
                className="bg-blue-500 h-2 rounded-full transition-all duration-300"
                style={{ width: `${downloadProgress.progress}%` }}
              ></div>
            </div>
          </div>
        )}

        {error && (
          <div className="mb-4 p-3 bg-red-100 border border-red-300 rounded text-red-700 text-sm">
            {error}
          </div>
        )}

        <div className="flex justify-end space-x-3">
          {!isDownloading && !modelStatus?.isInstalled && (
            <button
              onClick={handleDownload}
              className="px-4 py-2 bg-blue-500 text-white rounded hover:bg-blue-600 disabled:opacity-50"
            >
              Download Model
            </button>
          )}
          
          {error && (
            <button
              onClick={handleRetry}
              className="px-4 py-2 bg-blue-500 text-white rounded hover:bg-blue-600"
            >
              Retry
            </button>
          )}
          
          <button
            onClick={onClose}
            className="px-4 py-2 bg-gray-300 text-gray-700 rounded hover:bg-gray-400"
            disabled={isDownloading}
          >
            {isDownloading ? 'Downloading...' : 'Cancel'}
          </button>
        </div>

        {isDownloading && (
          <div className="mt-4 text-center text-sm text-gray-600">
            Please wait while the model downloads. This may take several minutes depending on the model size.
          </div>
        )}
      </div>
    </div>
  );
}
