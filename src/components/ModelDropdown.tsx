import React, { useState, useRef, useEffect } from 'react';
import { ChevronDown, Check, Zap } from 'lucide-react';
import { Provider } from './types';
import { Model, getModelsForProvider, getModelById } from '../config/models';
import { getAvailableModels, AvailableModel } from '../services/modelService';

interface ModelDropdownProps {
  provider: Provider;
  selectedModel: string;
  onModelChange: (model: string) => void;
  className?: string;
  position?: 'top' | 'bottom';
}

export function ModelDropdown({ 
  provider, 
  selectedModel, 
  onModelChange, 
  className = "",
  position = "bottom"
}: ModelDropdownProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [availableModelsData, setAvailableModelsData] = useState<AvailableModel[]>([]);
  const dropdownRef = useRef<HTMLDivElement>(null);

  // Only show in dev mode
  if (!window.electronAPI?.isDevMode) {
    return null;
  }

  const availableModels = getModelsForProvider(provider);
  const currentModel = availableModelsData.find(am => am.id === selectedModel) || getModelById(selectedModel);

  // Fetch available models on component mount
  useEffect(() => {
    getAvailableModels().then(setAvailableModelsData);
  }, [provider]);

  // Close dropdown when clicking outside
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const handleModelSelect = (modelId: string) => {
    onModelChange(modelId);
    setIsOpen(false);
  };

  if (availableModels.length === 0) {
    return (
      <div className={`rounded-xl border border-[#2b2b2e] p-2 text-sm text-zinc-500 ${className}`}>
        No models available
      </div>
    );
  }

  return (
    <div className={`relative ${className}`} ref={dropdownRef}>
      <button
        onClick={() => setIsOpen(!isOpen)}
        className="flex items-center justify-between w-full rounded-lg border border-[#2b2b2e] px-2 py-1 text-xs text-zinc-300 hover:bg-[#2a2a2d] transition-colors"
      >
        <div className="flex items-center gap-1">
          <Zap size={12} className="text-zinc-400" />
          <span className="truncate text-xs">
            {currentModel?.name || 'Model'}
          </span>
        </div>
        <ChevronDown size={12} className={`text-zinc-400 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
      </button>

      {isOpen && (
        <div className={`absolute left-0 right-0 bg-[#1a1a1d] border border-[#2b2b2e] rounded-xl shadow-xl z-50 max-h-64 overflow-y-auto ${
          position === 'top' 
            ? 'top-full mt-1' 
            : 'bottom-full mb-1'
        }`}>
          {availableModels.map((model) => {
            const availability = availableModelsData.find(am => am.id === model.id);
            const isAvailable = availability?.available ?? true;
            
            return (
              <button
                key={model.id}
                onClick={() => isAvailable && handleModelSelect(model.id)}
                disabled={!isAvailable}
                className={`w-full flex items-start justify-between p-3 text-left transition-colors ${
                  selectedModel === model.id ? 'bg-[#2a2a2d]' : ''
                } ${isAvailable ? 'hover:bg-[#2a2a2d]' : 'opacity-50 cursor-not-allowed'}`}
              >
                              <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-zinc-200 truncate">
                      {model.name}
                    </span>
                    {selectedModel === model.id && (
                      <Check size={14} className="text-green-400 flex-shrink-0" />
                    )}
                  </div>
                {model.description && (
                  <p className="text-xs text-zinc-400 mt-1 line-clamp-2">
                    {model.description}
                  </p>
                )}
                <div className="flex items-center gap-4 mt-2 text-xs text-zinc-500">
                  {availability?.company && (
                    <span>{availability.company}</span>
                  )}
                  {availability?.metadata.type && (
                    <span>{availability.metadata.type === 'local' ? 'Local' : 'API'}</span>
                  )}
                  {model.maxTokens && (
                    <span>{model.maxTokens.toLocaleString()} tokens</span>
                  )}
                  {availability?.metadata.parameters && (
                    <span>{availability.metadata.parameters}</span>
                  )}
                </div>
              </div>
            </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
