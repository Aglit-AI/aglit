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
  const sendMessage = useMessageStore(state => state.sendMessage);
  const stopStream = useMessageStore(state => state.stopStream);
  const { currentChatId, chats } = useChatStateStore();
  const { getAgentTools } = useAgentTools();
  const [showAgentSelector, setShowAgentSelector] = useState(false);
  const agentSelectorRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Delegate tool is model-driven only; no manual UI state

  // Check if there's any activity for the current chat - only show stop button while actively streaming
  const currentChat = currentChatId ? chats.find(chat => chat.id === currentChatId) : undefined;
  const isActivelyStreaming = useMessageStore(state => currentChatId ? state.isStreaming(currentChatId) : false);
  
  // Simple chat active state - only show Send button when user input is genuinely needed
  const isChatActive = () => {
    if (!currentChat || !currentChatId) return false; // Empty/no chat = show Send
    if (isActivelyStreaming) return true; // Actively streaming = show Stop
    
    // Check if chat was manually stopped by user
    const messageStore = useMessageStore.getState();
    if (messageStore.stoppedChats.has(currentChatId)) return false; // User stopped = show Send
    
    const lastMessage = currentChat.messages[currentChat.messages.length - 1];
    if (!lastMessage || currentChat.messages.length === 0) return false; // Empty chat = show Send
    
    // If last message is from user, chat is active (AI should respond)
    if (lastMessage.from?.name === 'User') return true; // Show Stop
    
    // If last message contains tool calls, chat is active (tool execution will continue)
    if (lastMessage.content.includes('```tool_call')) return true; // Show Stop
    
    // If assistant finished without tool calls, ready for user input
    return false; // Show Send
  };
  
  const showStopButton = isChatActive();
  
  // Use chat's agent or fall back to global current agent
  const effectiveAgentId = currentChat?.agentId || currentAgentId;

  // Get current input value for the active chat
  const currentInput = currentChatId ? inputStates[currentChatId] || value || '' : value || '';

  // Update input for current chat
  const setCurrentInput = (newValue: string) => {
    if (currentChatId) {
      setInputStates(prev => ({ ...prev, [currentChatId]: newValue }));
    }
    onInputChange?.(newValue);
  };

  const handleStopStream = async () => {
    if (currentChatId) {
      await stopStream(currentChatId);
    }
  };

  // Close agent selector on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (agentSelectorRef.current && !agentSelectorRef.current.contains(e.target as Node)) {
        setShowAgentSelector(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  // No manual delegate trigger

  const handleSendMessage = async () => {
    const content = currentInput.trim();
    if (!content && attachedFiles.length === 0) return;

    // Clear stopped state immediately when user starts sending (before AI response triggers)
    if (currentChatId) {
      const messageStore = useMessageStore.getState();
      useMessageStore.setState(state => ({
        stoppedChats: new Set([...state.stoppedChats].filter(id => id !== currentChatId))
      }));
    }

    // Include attachment filenames inline so downstream parsing can pick them up
    const attachmentNote =
      attachedFiles.length > 0
        ? `\n\nAttachments: ${attachedFiles.map(f => f.name).join(', ')}`
        : '';
    const contentToSend = `${content}${attachmentNote}`.trim();

    // If there's no current chat ID, create a new chat
    if (!currentChatId) {
      try {
        const { createChat } = useChatStateStore.getState();
        await createChat(contentToSend, currentAgentId);
        return;
      } catch (error) {
        console.error('Failed to create new chat:', error);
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
        type: 'task',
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
      if (isActivelyStreaming) {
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
      className={`relative ${className}`}
      style={{ WebkitAppRegion: 'no-drag', padding: '8px 16px 16px 16px' } as React.CSSProperties}
    >
      {/* Attached Files */}
      {attachedFiles.length > 0 && (
        <div className="mb-3 space-y-2">
          {attachedFiles.map((file, index) => (
            <div
              key={index}
              className="flex items-center justify-between bg-neutral-100 dark:bg-neutral-700 rounded-lg px-3 py-2"
            >
              <div className="flex items-center space-x-2">
                <Paperclip size={14} className="text-neutral-600 dark:text-neutral-400" />
                <span className="text-sm text-neutral-800 dark:text-neutral-200 truncate">
                  {file.name}
                </span>
                <span className="text-xs text-neutral-600 dark:text-neutral-400">
                  ({(file.size / 1024).toFixed(1)} KB)
                </span>
              </div>
              <button
                onClick={() => removeFile(index)}
                className="text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-200 text-sm"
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
        className="w-full h-16 rounded-2xl px-6 text-[15px] placeholder:text-neutral-500 dark:placeholder:text-neutral-400 bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100"
        style={
          {
            border: 'none',
            outline: 'none',
            boxShadow: 'none',
            WebkitAppearance: 'none',
            MozAppearance: 'none',
          } as React.CSSProperties
        }
        value={currentInput}
        onChange={e => {
          setCurrentInput(e.target.value);
        }}
        onKeyDown={handleKeyDown}
      />

      <div className="flex items-center justify-between mt-4 px-2">
        <div className="flex items-center gap-2">
          <button
            onClick={() => fileInputRef.current?.click()}
            className="rounded-xl border border-neutral-300 dark:border-neutral-600 p-2 text-sm text-neutral-700 dark:text-neutral-300 hover:bg-neutral-200 dark:hover:bg-neutral-700"
            title="Attach Files"
          >
            <Paperclip size={16} />
          </button>

          {/* Agent Selector - only show if agents exist */}
          {agents.length > 0 && (
            <div className="relative" ref={agentSelectorRef}>
              <button
                onClick={() => setShowAgentSelector(!showAgentSelector)}
                className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md border border-neutral-300 dark:border-neutral-600 hover:bg-neutral-200 dark:hover:bg-neutral-700 transition-colors text-neutral-900 dark:text-neutral-100 bg-white dark:bg-neutral-800"
                title="Select an existing agent"
              >
                <Bot size={16} className="text-neutral-700 dark:text-neutral-300" />
                <span className="text-[13px] font-medium">
                  {currentAgentId
                    ? agents.find(a => a.id === currentAgentId)?.name || 'Select Agent'
                    : 'Select Agent'}
                </span>
                <ChevronDown
                  size={14}
                  className={`text-neutral-600 dark:text-neutral-400 transition-transform ${showAgentSelector ? 'rotate-180' : ''}`}
                />
              </button>

              {showAgentSelector && (
                <div className="absolute left-0 top-full mt-2 bg-white dark:bg-neutral-800 border border-neutral-300 dark:border-neutral-600 rounded-lg shadow-xl p-2 min-w-[200px] max-h-[200px] overflow-y-auto z-20">
                  <div className="text-xs text-neutral-600 dark:text-neutral-400 px-2 py-1 font-medium uppercase tracking-wide">
                    Switch Agent
                  </div>
                  {agents.map(agent => (
                    <button
                      key={agent.id}
                      onClick={() => handleAgentSelect(agent.id)}
                      className={`w-full text-left px-3 py-2 rounded hover:bg-neutral-100 dark:hover:bg-neutral-700 transition-colors text-sm ${
                        currentAgentId === agent.id
                          ? 'bg-neutral-100 dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100 font-medium'
                          : 'text-neutral-800 dark:text-neutral-200'
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <Bot size={14} className="text-neutral-600 dark:text-neutral-400" />
                        <span className="truncate">{agent.name}</span>
                        {currentAgentId === agent.id && (
                          <div className="w-2 h-2 bg-blue-500 rounded-full ml-auto"></div>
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
            className="inline-flex items-center gap-1 px-2 py-1.5 rounded-md bg-gradient-to-r from-emerald-100 via-cyan-100 to-blue-100 dark:from-emerald-900/30 dark:via-cyan-900/30 dark:to-blue-900/30 border border-emerald-300/50 dark:border-emerald-600/30 text-[13px] text-emerald-700 dark:text-emerald-300 hover:from-emerald-200 hover:via-cyan-200 hover:to-blue-200 dark:hover:from-emerald-800/40 dark:hover:via-cyan-800/40 dark:hover:to-blue-800/40 transition font-medium"
            title="Create new agency"
          >
            <Plus size={14} className="text-emerald-600 dark:text-emerald-400" />
            New Agency
          </button>

          {/* Delegate UI removed: delegation occurs through model/tool calls only */}
        </div>

        <div className="flex items-center gap-2">
          {showStopButton ? (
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
              className="grid place-items-center rounded-full bg-gradient-to-br from-emerald-500 to-blue-500 hover:from-emerald-600 hover:to-blue-600 w-9 h-9 text-white shadow-lg hover:shadow-xl transition transform hover:-translate-y-0.5 border border-emerald-400"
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
