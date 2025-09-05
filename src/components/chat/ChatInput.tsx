import React, { useEffect, useRef, useState } from 'react';

import { ArrowUp, Bot, ChevronDown, Paperclip, Plus, Square } from 'lucide-react';

import { useAgentTools } from '../../hooks/useTools';
import { useAgentStore } from '../../stores/agentStore';
import { useChatStateStore } from '../../stores/chatStateStore';
import { useMessageStore } from '../../stores/messageStore';
import { AgentId } from '../types';

interface ChatInputProps {
  placeholder?: string;
  className?: string;
  position?: 'top' | 'bottom';
  onSettingsClick?: () => void;
  onMakeAgentClick?: () => void;
  onNavigateToAgents?: () => void;
  onInputChange?: (value: string) => void;
  value?: string;
}

export function ChatInput({
  placeholder = 'I can help you test your tool. I struggle a bit to plan multi step tasks but can assist with testing for your agent.',
  className = '',
  position = 'bottom',
  onSettingsClick,
  onMakeAgentClick,
  onNavigateToAgents,
  onInputChange,
  value,
}: ChatInputProps) {
  // Store input state per chat ID
  const [inputStates, setInputStates] = useState<Record<string, string>>({});
  const [attachedFiles, setAttachedFiles] = useState<File[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { agents, currentAgentId, setCurrentAgent } = useAgentStore();
  const { sendMessage, stopStream } = useMessageStore();
  const { currentChatId, chats } = useChatStateStore();
  const { getAgentTools } = useAgentTools();
  const [showAgentSelector, setShowAgentSelector] = useState(false);
  const agentSelectorRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Check if there's an active stream for the current chat
  const currentChat = currentChatId ? chats.find(chat => chat.id === currentChatId) : undefined;
  const isStreamActive = currentChat?.isStreaming || false;

  // Get current input value for the active chat
  const currentInput = currentChatId ? inputStates[currentChatId] || value || '' : value || '';

  // Update input for current chat
  const setCurrentInput = (newValue: string) => {
    if (currentChatId) {
      setInputStates(prev => ({ ...prev, [currentChatId]: newValue }));
    }
    onInputChange?.(newValue);
  };

  const handleStopStream = () => {
    stopStream(currentChatId);
  };

  const handleSendMessage = async () => {
    const content = currentInput.trim();
    if (!content && attachedFiles.length === 0) return;

    // Include attachment filenames inline so downstream parsing can pick them up
    const attachmentNote =
      attachedFiles.length > 0
        ? `\n\nAttachments: ${attachedFiles.map(f => f.name).join(', ')}`
        : '';
    const contentToSend = `${content}${attachmentNote}`.trim();

    // If there's no current chat ID, create a new chat and send the message
    if (!currentChatId) {
      try {
        const { createChat, setCurrentView } = useChatStateStore.getState();
        const chatId = await createChat(contentToSend, currentAgentId);
        setCurrentView('chat');
        return;
      } catch (error) {
        console.error('Failed to create new chat:', error);
        // Restore the input if creating chat failed
        setCurrentInput(content);
        return;
      }
    }

    // We have a currentChatId, so send the message directly

    // Clear input immediately when sending
    setCurrentInput('');
    setAttachedFiles([]);

    console.log(`🔥 [CHAT-INPUT] Sending message with agent: ${currentAgentId}`, {
      currentChatId,
      contentToSend: contentToSend.substring(0, 50),
    });

    try {
      // Create default participants for the conversation
      const userParticipant = { name: 'User', id: 'user' as const };
      const agentParticipant = { name: 'Assistant', id: currentAgentId as AgentId };
      
      await sendMessage({
        content: contentToSend,
        chatId: currentChatId,
        from: userParticipant,
        to: agentParticipant,
        type: 'task'
      });
    } catch (error) {
      // Restore the input if sending failed
      setCurrentInput(content);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // Handle cmd+a (macOS) or ctrl+a (Windows/Linux) for select all
    if (e.key === 'a' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      // Programmatically select all text
      if (inputRef.current) {
        inputRef.current.select();
      }
      return;
    }
    
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (isStreamActive) {
        handleStopStream();
      } else {
        handleSendMessage();
      }
    }
  };

  const handleFileAttach = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    setAttachedFiles(prev => [...prev, ...files]);
  };

  const removeFile = (index: number) => {
    setAttachedFiles(prev => prev.filter((_, i) => i !== index));
  };

  // Close dropdowns when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (agentSelectorRef.current && !agentSelectorRef.current.contains(event.target as Element)) {
        setShowAgentSelector(false);
      }
    };

    if (showAgentSelector) {
      document.addEventListener('mousedown', handleClickOutside);
    }

    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [showAgentSelector]);

  // Update local state when value prop changes
  useEffect(() => {
    if (value !== undefined) {
      setCurrentInput(value);
    }
  }, [value]);

  // Handle agent selection - this will override current tools
  const handleAgentSelect = async (agentId: string) => {
    setCurrentAgent(agentId);
    setShowAgentSelector(false);

    try {
      // Load the agent's tools and override the current chat context
      const agentTools = await getAgentTools(agentId);

      // Show a brief notification to user
      const agentName = agents.find(a => a.id === agentId)?.name || 'Unknown';
    } catch (error) {
      // Handle error silently
    }
  };

  return (
    <div
      className={`relative rounded-[28px] border border-black/10 dark:border-dark-surface-400 bg-white/80 dark:bg-dark-surface-200/90 backdrop-blur shadow-xl p-4 ${className}`}
      style={{ WebkitAppRegion: 'no-drag', minWidth: '500px' } as React.CSSProperties}
    >
      {/* Attached Files */}
      {attachedFiles.length > 0 && (
        <div className="mb-3 space-y-2">
          {attachedFiles.map((file, index) => (
            <div
              key={index}
              className="flex items-center justify-between bg-warm-200 rounded-lg px-3 py-2"
            >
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
        ref={inputRef}
        placeholder={placeholder}
        className="w-full h-16 rounded-2xl px-4 text-[15px] focus:outline-none placeholder:text-warm-600 dark:placeholder:text-dark-surface-500 bg-transparent text-warm-900 dark:text-dark-bg-800"
        value={currentInput}
        onChange={e => {
          setCurrentInput(e.target.value);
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
                  {currentAgentId
                    ? agents.find(a => a.id === currentAgentId)?.name || 'Select Agent'
                    : 'Select Agent'}
                </span>
                <ChevronDown
                  size={14}
                  className={`text-warm-600 transition-transform ${showAgentSelector ? 'rotate-180' : ''}`}
                />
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
                        currentAgentId === agent.id
                          ? 'bg-warm-100 text-warm-900 font-medium'
                          : 'text-warm-800'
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
          {isStreamActive ? (
            <button
              onClick={handleStopStream}
              className="grid place-items-center rounded-full bg-red-500 hover:bg-red-600 w-9 h-9 text-white shadow-lg hover:shadow-xl transition transform hover:-translate-y-0.5 border border-red-500"
              title="Stop"
            >
              <Square size={12} />
            </button>
          ) : (
            <button
              onClick={handleSendMessage}
              className="grid place-items-center rounded-full bg-accent-yellow hover:bg-accent-yellow/80 w-9 h-9 text-warm-900 shadow-lg hover:shadow-xl transition transform hover:-translate-y-0.5 border border-accent-yellow"
              title="Send"
              disabled={!currentInput.trim() && attachedFiles.length === 0}
            >
              <ArrowUp size={16} />
            </button>
          )}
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
    </div>
  );
}
