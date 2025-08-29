import React, { useState, useEffect, useRef } from 'react';
import { Message, Provider } from './types';
import { ChatMessage } from './ChatMessage';
import { ChatInput } from './ChatInput';
import { ActionProposal, ExecutingActions } from './ActionProposal';
import { useChatStore } from '../stores/chatStore';

interface ChatViewProps {
  chatId: string;
  title: string;
  messages: Message[];
  onSendMessage: (content: string) => void;
  onBack: () => void;
  provider: Provider;
  onProviderChange: (provider: Provider) => void;
  selectedModel: string;
  onModelChange: (model: string) => void;
  isBrowserActive?: boolean;
}

export function ChatView({
  chatId,
  title,
  messages,
  onSendMessage,
  onBack,
  provider,
  onProviderChange,
  selectedModel,
  onModelChange,
  isBrowserActive
}: ChatViewProps) {
  const messagesEndRef = useRef<any>(null);
  
  // Get proposed and executing actions from store
  const { proposedActions, executingActions, approveAction, rejectAction } = useChatStore();
  const currentProposedActions = proposedActions[chatId] || [];
  const currentExecutingActions = executingActions[chatId] || [];

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages]);

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center gap-3 p-4">
        <button
          onClick={onBack}
          className="text-warm-600 hover:text-warm-900 transition-colors"
        >
          All Chats
        </button>
        <span className="text-warm-500">/</span>
        <span className="text-warm-900 font-medium">{title}</span>
      </div>

      {/* Messages */}
      <div className="flex-1 overflow-auto p-4 space-y-4">
        {messages.length === 0 ? (
          <div className="text-center text-warm-600 mt-8">
            Start a conversation by typing a message below.
          </div>
        ) : (
          messages.map((message, index) => (
            <ChatMessage 
              key={index} 
              message={message} 
              isBrowserActive={isBrowserActive && index === messages.length - 1} // Only show browser for last assistant message
              toolExecutions={message.toolExecutions || []}
              onApproveAction={(actionId, approvalType) => approveAction(chatId, actionId, approvalType)}
              onRejectAction={(actionId, feedback) => rejectAction(chatId, actionId, feedback)}
            />
          ))
        )}
        
        {/* Executing Actions */}
        {currentExecutingActions.length > 0 && (
          <ExecutingActions
            actions={currentExecutingActions}
            className="mt-4"
          />
        )}
        
        <div ref={messagesEndRef} />
      </div>

      {/* Input */}
      <div>
        <ChatInput
          onSendMessage={onSendMessage}
          provider={provider}
          onProviderChange={onProviderChange}
          selectedModel={selectedModel}
          onModelChange={onModelChange}
          position="bottom"
        />
      </div>
    </div>
  );
}
