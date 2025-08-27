import React, { useState, useEffect } from 'react';
import { ollamaService, OllamaInstallationStatus } from '../services/ollamaService';

export function OllamaStatus() {
  const [status, setStatus] = useState<OllamaInstallationStatus | null>(null);
  const [isInstalling, setIsInstalling] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);

  useEffect(() => {
    checkStatus();
    // Start monitoring for updates
    const interval = setInterval(checkStatus, 3000);
    return () => clearInterval(interval);
  }, []);

  const checkStatus = async () => {
    const currentStatus = await ollamaService.checkInstallation();
    setStatus(currentStatus);
  };

  const handleInstallOllama = async () => {
    setIsInstalling(true);
    try {
      const success = await ollamaService.installOllama();
      if (success) {
        await checkStatus();
      }
    } catch (error) {
      console.error('Failed to install Ollama:', error);
    } finally {
      setIsInstalling(false);
    }
  };

  const handleDownloadModels = async () => {
    setIsDownloading(true);
    try {
      await ollamaService.startAutomaticModelDownload();
    } catch (error) {
      console.error('Failed to download models:', error);
    } finally {
      setIsDownloading(false);
    }
  };

  if (!status) {
    return (
      <div className="p-4 bg-gray-100 rounded-lg">
        <div className="animate-pulse">
          <div className="h-4 bg-gray-300 rounded w-1/4 mb-2"></div>
          <div className="h-4 bg-gray-300 rounded w-1/2"></div>
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 bg-white border border-gray-200 rounded-lg shadow-sm">
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-lg font-semibold text-gray-900">Ollama Status</h3>
        <div className={`px-2 py-1 rounded-full text-xs font-medium ${
          status.installed 
            ? 'bg-green-100 text-green-800' 
            : 'bg-red-100 text-red-800'
        }`}>
          {status.installed ? 'Installed' : 'Not Installed'}
        </div>
      </div>

      {status.version && (
        <p className="text-sm text-gray-600 mb-3">Version: {status.version}</p>
      )}

      {!status.installed && (
        <div className="mb-4">
          <p className="text-sm text-gray-600 mb-2">
            Ollama is not installed. Install it to use local AI models.
          </p>
          <button
            onClick={handleInstallOllama}
            disabled={isInstalling}
            className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isInstalling ? 'Installing...' : 'Install Ollama'}
          </button>
        </div>
      )}

      {status.installed && (
        <div className="space-y-3">
          <div>
            <h4 className="text-sm font-medium text-gray-900 mb-2">Available Models</h4>
            {status.models.length === 0 ? (
              <p className="text-sm text-gray-500">No models installed</p>
            ) : (
              <div className="space-y-1">
                {status.models.map((model) => (
                  <div key={model} className="flex items-center justify-between p-2 bg-gray-50 rounded">
                    <span className="text-sm text-gray-700">{model}</span>
                    <span className="text-xs text-green-600">✓ Available</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {status.models.length === 0 && (
            <div>
              <p className="text-sm text-gray-600 mb-2">
                Download models to start using Ollama. We'll start with the fast 270M model, then download the better 4B model.
              </p>
              <button
                onClick={handleDownloadModels}
                disabled={isDownloading || status.downloading}
                className="px-4 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isDownloading || status.downloading ? 'Downloading...' : 'Download Models'}
              </button>
            </div>
          )}

          {status.downloading && (
            <div>
              <h4 className="text-sm font-medium text-gray-900 mb-2">Download Progress</h4>
              {Object.entries(status.downloadProgress).map(([model, progress]) => (
                <div key={model} className="mb-2">
                  <div className="flex justify-between text-xs text-gray-600 mb-1">
                    <span>{model}</span>
                    <span>{progress.progress.toFixed(1)}%</span>
                  </div>
                  <div className="w-full bg-gray-200 rounded-full h-2">
                    <div 
                      className="bg-blue-600 h-2 rounded-full transition-all duration-300"
                      style={{ width: `${progress.progress}%` }}
                    ></div>
                  </div>
                  <p className="text-xs text-gray-500 mt-1">{progress.status}</p>
                </div>
              ))}
            </div>
          )}

          {status.models.length > 0 && (
            <div>
              <h4 className="text-sm font-medium text-gray-900 mb-2">Best Available Model</h4>
              <div className="p-2 bg-blue-50 rounded border border-blue-200">
                <span className="text-sm font-medium text-blue-900">
                  {ollamaService.getBestAvailableModel() || 'None'}
                </span>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
