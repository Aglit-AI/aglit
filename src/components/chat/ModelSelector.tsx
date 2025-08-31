import React, { useEffect, useState } from 'react';
import { useChatRouter } from '../../router/chat-router';
import { ModelStatus, DownloadProgress } from '../../router/chat-router';
import { Model } from '../../config/models';
import { ModelDownloadPopup } from './ModelDownloadPopup';

interface ModelSelectorProps {
  selectedModel: string;
  onModelSelect: (modelId: string) => void;
  provider?: string;
}

export function ModelSelector({ 
  selectedModel, 
  onModelSelect, 
  provider 
}: ModelSelectorProps) {
  const chatRouter = useChatRouter();
  const [models, setModels] = useState<Model[]>([]);
  const [modelStatuses, setModelStatuses] = useState<ModelStatus[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [downloadPopup, setDownloadPopup] = useState<{
    isOpen: boolean;
    modelId: string;
  } | null>(null);

  useEffect(() => {
    loadModels();
  }, [provider]);

  useEffect(() => {
    if (models.length > 0) {
      loadModelStatuses();
    }
  }, [models]);

  const loadModels = () => {
    if (provider) {
      const providerModels = chatRouter.getModelsForProvider(provider);
      setModels(providerModels);
    } else {
      const allModels = chatRouter.getAllAvailableModels();
      setModels(allModels);
    }
  };

  const loadModelStatuses = async () => {
    try {
      setIsLoading(true);
      const statuses = await chatRouter.getAllModelsWithStatus();
      setModelStatuses(statuses);
    } catch (error) {
      console.error('Failed to load model statuses:', error);
    } finally {
      setIsLoading(false);
    }
  };

  const getModelStatus = (modelId: string): ModelStatus | undefined => {
    return modelStatuses.find(status => status.id === modelId);
  };

  const handleModelSelect = async (modelId: string) => {
    const status = getModelStatus(modelId);
    
    if (status && !status.isInstalled && status.provider === 'ollama') {
      // Show download popup for Ollama models that aren't installed
      setDownloadPopup({ isOpen: true, modelId });
    } else {
      // Model is ready to use
      onModelSelect(modelId);
    }
  };

  const handleDownloadComplete = () => {
    // Refresh model statuses after download
    loadModelStatuses();
    // Select the downloaded model
    if (downloadPopup) {
      onModelSelect(downloadPopup.modelId);
    }
  };

  const getStatusIcon = (status: ModelStatus) => {
    if (status.isDownloading) {
      return (
        <div className="w-4 h-4 border-2 border-blue-500 border-t-transparent rounded-full animate-spin"></div>
      );
    }
    
    if (status.isInstalled) {
      return (
        <div className="w-4 h-4 bg-green-500 rounded-full flex items-center justify-center">
          <svg className="w-3 h-3 text-white" fill="currentColor" viewBox="0 0 20 20">
            <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
          </svg>
        </div>
      );
    }
    
    if (status.provider === 'ollama') {
      return (
        <div className="w-4 h-4 bg-amber-500 rounded-full flex items-center justify-center">
          <svg className="w-3 h-3 text-white" fill="currentColor" viewBox="0 0 20 20">
            <path fillRule="evenodd" d="M3 17a1 1 0 011-1h12a1 1 0 110 2H4a1 1 0 01-1-1zm3.293-7.707a1 1 0 011.414 0L9 10.586V3a1 1 0 112 0v7.586l1.293-1.293a1 1 0 111.414 1.414l-3 3a1 1 0 01-1.414 0l-3-3a1 1 0 010-1.414z" clipRule="evenodd" />
          </svg>
        </div>
      );
    }
    
    return (
      <div className="w-4 h-4 bg-gray-400 rounded-full"></div>
    );
  };

  const getStatusText = (status: ModelStatus) => {
    if (status.isDownloading) return 'Downloading...';
    if (status.isInstalled) return 'Ready';
    if (status.provider === 'ollama') return 'Download Required';
    return 'Available';
  };

  const getStatusColor = (status: ModelStatus) => {
    if (status.isDownloading) return 'text-blue-600';
    if (status.isInstalled) return 'text-green-600';
    if (status.provider === 'ollama') return 'text-amber-600';
    return 'text-gray-600';
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center p-4">
        <div className="w-6 h-6 border-2 border-blue-500 border-t-transparent rounded-full animate-spin"></div>
        <span className="ml-2 text-gray-600">Loading models...</span>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="text-sm font-medium text-gray-700 mb-2">
        Available Models ({models.length})
      </div>
      
      <div className="space-y-2 max-h-64 overflow-y-auto">
        {models.map((model) => {
          const status = getModelStatus(model.id);
          const isSelected = selectedModel === model.id;
          
          return (
            <div
              key={model.id}
              className={`p-3 border rounded-lg cursor-pointer transition-colors ${
                isSelected 
                  ? 'border-blue-500 bg-blue-50' 
                  : 'border-gray-200 hover:border-gray-300 hover:bg-gray-50'
              }`}
              onClick={() => handleModelSelect(model.id)}
            >
              <div className="flex items-center justify-between">
                <div className="flex-1">
                  <div className="flex items-center space-x-3">
                    {status && getStatusIcon(status)}
                    <div>
                      <div className="font-medium text-gray-900">{model.name}</div>
                      <div className="text-sm text-gray-500">
                        {model.company} • {model.metadata.parameters}
                        {model.metadata.features && (
                          <span className="ml-2 text-xs bg-gray-100 px-2 py-1 rounded">
                            {model.metadata.features.slice(0, 2).join(', ')}
                            {model.metadata.features.length > 2 && '...'}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
                
                <div className="flex items-center space-x-2">
                  {status && (
                    <span className={`text-xs font-medium ${getStatusColor(status)}`}>
                      {getStatusText(status)}
                    </span>
                  )}
                  
                  {isSelected && (
                    <div className="w-2 h-2 bg-blue-500 rounded-full"></div>
                  )}
                </div>
              </div>
              
              {model.description && (
                <div className="mt-2 text-sm text-gray-600">
                  {model.description}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Download Popup */}
      {downloadPopup && (
        <ModelDownloadPopup
          modelId={downloadPopup.modelId}
          isOpen={downloadPopup.isOpen}
          onClose={() => setDownloadPopup(null)}
          onDownloadComplete={handleDownloadComplete}
        />
      )}
    </div>
  );
}
