import React, { useState, useRef, useEffect } from 'react';
import { ChevronDown, Check, Zap } from 'lucide-react';
import { Provider } from './types';
import { useModelStore } from '../stores/modelStore';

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
  const dropdownRef = useRef<HTMLDivElement>(null);
  
  const { getAvailableModels, getCurrentModel, setSelectedModel } = useModelStore();
  
  // Only show tool-enabled models
  const availableModels = getAvailableModels().filter(model => 
    model.id.includes('tools') || model.description?.toLowerCase().includes('tool')
  );
  
  const currentModel = getCurrentModel()?.model;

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
    // Use the store's setSelectedModel method
    setSelectedModel(provider, modelId);
    onModelChange(modelId);
    setIsOpen(false);
  };

  if (availableModels.length === 0) {
    return (
      <div className={`rounded-xl border border-warm-300 p-2 text-sm text-warm-600 ${className}`}>
        No models available
      </div>
    );
  }

  return (
    <div className={`relative ${className}`} ref={dropdownRef}>
      <button
        onClick={() => setIsOpen(!isOpen)}
        className="flex items-center justify-between w-full rounded-xl border border-warm-300 p-2 text-sm text-warm-800 hover:bg-warm-200 transition-colors"
      >
        <div className="flex items-center gap-2">
          <Zap size={14} className="text-warm-600" />
          <span className="truncate">
            {currentModel?.name || 'Select Model'}
          </span>
        </div>
        <ChevronDown size={14} className={`text-warm-600 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
      </button>

      {isOpen && (
        <div className={`absolute left-0 right-0 bg-cream-100 border border-warm-300 rounded-xl shadow-xl z-50 max-h-64 overflow-y-auto ${
          position === 'top' 
            ? 'top-full mt-1' 
            : 'bottom-full mb-1'
        }`}>
          {availableModels.map((model) => (
            <button
              key={model.id}
              onClick={() => handleModelSelect(model.id)}
              className={`w-full flex items-start justify-between p-3 text-left transition-colors ${
                selectedModel === model.id ? 'bg-warm-200' : ''
              } hover:bg-warm-200`}
            >
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-warm-900 truncate">
                    {model.name}
                  </span>
                  {selectedModel === model.id && (
                    <Check size={14} className="text-green-400 flex-shrink-0" />
                  )}
                  </div>
                {model.description && (
                  <p className="text-xs text-warm-600 mt-1 line-clamp-2">
                    {model.description}
                  </p>
                )}
                <div className="flex items-center gap-4 mt-2 text-xs text-warm-600">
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
