import React, { useState, useRef, useEffect } from 'react';
import { ArrowUp, Paperclip, Bot, ChevronDown, Plus, Zap } from 'lucide-react';
import { useAgentStore } from '../../stores/agentStore';
import { useMessageStore } from '../../stores/messageStore';
import { useChatStateStore } from '../../stores/chatStateStore';
import { useAgentTools } from '../../hooks/useTools';
import { useChatRouter } from '../../router/chat-router';
import { ModelDownloadPopup } from './ModelDownloadPopup';
import { Model } from '../../config/models';

interface ChatInputProps {
  placeholder?: string;
  className?: string;
  position?: 'top' | 'bottom';
  onSettingsClick?: () => void;
  onMakeAgentClick?: () => void;
  onNavigateToAgents?: () => void;
  onInputChange?: (value: string) => void;
}

export function ChatInput({ 
  placeholder = "I can help you test your tool. I struggle a bit to plan multi step tasks but can assist with testing for your agent.",
  className = "",
  position = "bottom",
  onSettingsClick,
  onMakeAgentClick,
  onNavigateToAgents,
  onInputChange
}: ChatInputProps) {
  const [input, setInput] = useState("");
  const [attachedFiles, setAttachedFiles] = useState<File[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { agents, currentAgentId, setCurrentAgent } = useAgentStore();
  const { sendMessage } = useMessageStore();
  const { currentChatId } = useChatStateStore();
  const { getAgentTools } = useAgentTools();
  const chatRouter = useChatRouter();
  const [showAgentSelector, setShowAgentSelector] = useState(false);
  const [showModelSelector, setShowModelSelector] = useState(false);
  const [showDownloadPopup, setShowDownloadPopup] = useState(false);
  const [selectedModelForDownload, setSelectedModelForDownload] = useState<string>('');
  const [availableModels, setAvailableModels] = useState<Model[]>([]);
  const [currentModel, setCurrentModel] = useState<Model | null>(null);
  const agentSelectorRef = useRef<HTMLDivElement>(null);
  const modelSelectorRef = useRef<HTMLDivElement>(null);

  // Load available models from chat-router
  useEffect(() => {
    const models = chatRouter.getAllAvailableModels();
    setAvailableModels(models);
    
    // Set current model
    const currentModelId = chatRouter.getSelectedModel();
    if (currentModelId) {
      const model = models.find(m => m.id === currentModelId);
      setCurrentModel(model || null);
    }
  }, []);

  const handleSendMessage = async () => {
    const content = input.trim();
    if (!content && attachedFiles.length === 0) return;

    // If there's no current chat ID, create a new chat instead of sending a message
    if (!currentChatId) {
      // Call the onCreateNewChat callback to create a new chat
      if (onMakeAgentClick) {
        onMakeAgentClick();
        // The message will be handled by the chat creation flow
        setInput("");
        setAttachedFiles([]);
        return;
      }
      return;
    }

    // Validate model before sending message
    const currentModelId = chatRouter.getSelectedModel();
    if (currentModelId) {
      try {
        const validation = await chatRouter.validateModelForUse(currentModelId);
        
        if (!validation.isValid && validation.needsDownload) {
          // Show download popup
          setSelectedModelForDownload(currentModelId);
          setShowDownloadPopup(true);
          return;
        }
      } catch (error) {
        console.error('Model validation failed:', error);
        // Continue with message sending even if validation fails
      }
    }

    // Include attachment filenames inline so downstream parsing can pick them up
    const attachmentNote = attachedFiles.length > 0
      ? `\n\nAttachments: ${attachedFiles.map(f => f.name).join(', ')}`
      : '';
    const contentToSend = `${content}${attachmentNote}`.trim();

    try {
      await sendMessage(contentToSend, currentChatId, currentAgentId);
      setInput("");
      setAttachedFiles([]);
    } catch (error) {
      console.error('Failed to send message:', error);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSendMessage();
    }
  };

  const handleFileAttach = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    setAttachedFiles(prev => [...prev, ...files]);
  };

  const removeFile = (index: number) => {
    setAttachedFiles(prev => prev.filter((_, i) => i !== index));
  };

  const handleModelSelect = async (model: Model) => {
    // Validate model before selecting
    try {
      const validation = await chatRouter.validateModelForUse(model.id);
      
      if (!validation.isValid && validation.needsDownload) {
        // Show download popup
        setSelectedModelForDownload(model.id);
        setShowDownloadPopup(true);
        return;
      }
      
      // Model is ready, select it
      chatRouter.setSelectedModel(model.id);
      setCurrentModel(model);
      setShowModelSelector(false);
    } catch (error) {
      console.error('Model validation failed:', error);
      // Still select the model even if validation fails
      chatRouter.setSelectedModel(model.id);
      setCurrentModel(model);
      setShowModelSelector(false);
    }
  };

  const handleDownloadComplete = () => {
    setShowDownloadPopup(false);
    // Try to send the message again after download
    setTimeout(() => {
      handleSendMessage();
    }, 1000);
  };

  // Close dropdowns when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (agentSelectorRef.current && !agentSelectorRef.current.contains(event.target as Element)) {
        setShowAgentSelector(false);
      }
      if (modelSelectorRef.current && !modelSelectorRef.current.contains(event.target as Element)) {
        setShowModelSelector(false);
      }
    };

    if (showAgentSelector || showModelSelector) {
      document.addEventListener('mousedown', handleClickOutside);
    }

    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [showAgentSelector, showModelSelector]);

  // Handle agent selection - this will override current tools
  const handleAgentSelect = async (agentId: string) => {
    setCurrentAgent(agentId);
    setShowAgentSelector(false);
    
    try {
      // Load the agent's tools and override the current chat context
      const agentTools = await getAgentTools(agentId);
      console.log(`Switched to agent: ${agentId}, tools:`, agentTools);
      
      // Notify parent component about the tool override
      // if (onAgentToolsOverride) { // This prop was removed, so this line is removed
      //   onAgentToolsOverride(agentTools);
      // }
      
      // Show a brief notification to user
      const agentName = agents.find(a => a.id === agentId)?.name || 'Unknown';
      console.log(`Agent "${agentName}" loaded with ${agentTools.length} tools`);
      
    } catch (error) {
      console.error('Failed to load agent tools:', error);
    }
  };

  return (
    <div className={`relative rounded-[28px] border border-black/10 dark:border-dark-surface-400 bg-white/80 dark:bg-dark-surface-200/90 backdrop-blur shadow-xl p-4 ${className}`} style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
      {/* Attached Files */}
      {attachedFiles.length > 0 && (
        <div className="mb-3 space-y-2">
          {attachedFiles.map((file, index) => (
            <div key={index} className="flex items-center justify-between bg-warm-200 rounded-lg px-3 py-2">
              <div className="flex items-center space-x-2">
                <Paperclip size={14} className="text-warm-600" />
                <span className="text-sm text-warm-800 truncate">{file.name}</span>
                <span className="text-xs text-warm-600">({(file.size / 1024).toFixed(1)} KB)</span>
              </div>
              <button
                onClick={() => removeFile(index)}
                className="text-warm-600 hover:text-warm-900 text-sm"
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}

      <input
        placeholder={placeholder}
        className="w-full h-16 rounded-2xl px-4 text-[15px] focus:outline-none placeholder:text-warm-600 dark:placeholder:text-dark-surface-500 bg-transparent text-warm-900 dark:text-dark-bg-800"
        value={input}
        onChange={(e) => {
          setInput(e.target.value);
          onInputChange?.(e.target.value);
        }}
        onKeyDown={handleKeyDown}
      />
      
      <div className="flex items-center justify-between mt-4 px-1">
        <div className="flex items-center gap-2">
          <button 
            onClick={() => fileInputRef.current?.click()}
            className="rounded-xl border border-warm-300 p-2 text-sm text-warm-700 hover:bg-warm-200" 
            title="Attach Files"
          >
            <Paperclip size={16} />
          </button>

          {/* Agent Selector - only show if agents exist */}
          {agents.length > 0 && (
            <div className="relative" ref={agentSelectorRef}>
              <button
                onClick={() => setShowAgentSelector(!showAgentSelector)}
                className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md border border-warm-300 hover:bg-warm-200 transition-colors text-warm-900 bg-white/70"
                title="Select an existing agent"
              >
                <Bot size={16} className="text-warm-700" />
                <span className="text-[13px] font-medium">
                  {currentAgentId ? 
                    agents.find(a => a.id === currentAgentId)?.name || 'Select Agent' : 
                    'Select Agent'
                  }
                </span>
                <ChevronDown size={14} className={`text-warm-600 transition-transform ${showAgentSelector ? 'rotate-180' : ''}`} />
              </button>
              
              {showAgentSelector && (
                <div className="absolute left-0 top-full mt-2 bg-white border border-warm-300 rounded-lg shadow-xl p-2 min-w-[200px] max-h-[200px] overflow-y-auto z-20">
                  <div className="text-xs text-warm-600 px-2 py-1 font-medium uppercase tracking-wide">
                    Switch Agent
                  </div>
                  {agents.map(agent => (
                    <button
                      key={agent.id}
                      onClick={() => handleAgentSelect(agent.id)}
                      className={`w-full text-left px-3 py-2 rounded hover:bg-warm-100 transition-colors text-sm ${
                        currentAgentId === agent.id ? 'bg-warm-100 text-warm-900 font-medium' : 'text-warm-800'
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <Bot size={14} className="text-warm-600" />
                        <span className="truncate">{agent.name}</span>
                        {currentAgentId === agent.id && (
                          <div className="w-2 h-2 bg-accent-yellow rounded-full ml-auto"></div>
                        )}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          
          {/* Create Agent Button */}
          <button
            onClick={() => onNavigateToAgents?.()}
            className="inline-flex items-center gap-1 px-2 py-1.5 rounded-md bg-gradient-to-r from-warm-100 to-cream-200 border border-warm-300 text-[13px] text-warm-900 hover:from-warm-200 hover:to-cream-300 transition"
            title="Create new agent"
          >
            <Plus size={14} />
            New Agent
          </button>
        </div>
        
        <div className="flex items-center gap-2">
          {/* Model Selector */}
          {availableModels.length > 0 && (
            <div className="relative" ref={modelSelectorRef}>
              <button
                onClick={() => setShowModelSelector(!showModelSelector)}
                className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md hover:bg-warm-200 transition-colors text-warm-900 bg-white/70"
                title="Select model"
              >
                <span className="text-[13px] font-medium">
                  {currentModel ? currentModel.name : 'Select Model'}
                </span>
                <ChevronDown size={14} className={`text-warm-600 transition-transform ${showModelSelector ? 'rotate-180' : ''}`} />
              </button>
              
              {showModelSelector && (
                <div className="absolute right-0 top-full mt-2 bg-white border border-warm-300 rounded-lg shadow-xl p-2 min-w-[250px] max-h-[300px] overflow-y-auto z-20">
                  <div className="text-xs text-warm-600 px-2 py-1 font-medium uppercase tracking-wide">
                    Select Model
                  </div>
                  {availableModels.map(model => (
                    <button
                      key={model.id}
                      onClick={() => handleModelSelect(model)}
                      className={`w-full text-left px-3 py-2 rounded hover:bg-warm-100 transition-colors text-sm ${
                        currentModel?.id === model.id 
                          ? 'bg-warm-100 text-warm-900 font-medium' 
                          : 'text-warm-800'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <div>
                          <div className="font-medium">
                            {model.name}
                          </div>
                          <div className="text-xs text-warm-600 capitalize">{model.provider}</div>
                          {model.metadata.features && (
                            <div className="text-xs text-warm-500">
                              {model.metadata.features.slice(0, 2).join(', ')}
                              {model.metadata.features.length > 2 && '...'}
                            </div>
                          )}
                        </div>
                        {currentModel?.id === model.id && (
                          <div className="w-2 h-2 bg-accent-yellow rounded-full"></div>
                        )}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <button 
            onClick={handleSendMessage} 
            className="grid place-items-center rounded-full bg-accent-yellow hover:bg-accent-yellow/80 w-9 h-9 text-warm-900 shadow-lg hover:shadow-xl transition transform hover:-translate-y-0.5 border border-accent-yellow" 
            title="Send"
          >
            <ArrowUp size={16} />
          </button>
        </div>
    </div>

      {/* Hidden file input */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        onChange={handleFileAttach}
        className="hidden"
        accept="*/*"
      />

      {/* Model Download Popup */}
      {showDownloadPopup && (
        <ModelDownloadPopup
          modelId={selectedModelForDownload}
          isOpen={showDownloadPopup}
          onClose={() => setShowDownloadPopup(false)}
          onDownloadComplete={handleDownloadComplete}
        />
      )}

    </div>
  );
}
