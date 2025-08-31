import React, { useState } from 'react';
import { ChatMessage } from './ChatMessage';
import { ChatInput } from './ChatInput';
import { Message } from '../types';

interface ChatAreaProps {
  messages: Message[];
  className?: string;
  position?: 'top' | 'bottom';
  onNavigateToAgents?: () => void;
  onCreateNewChat?: (message: string) => void;
}

export function ChatArea({ 
  messages, 
  className = "",
  position = "bottom",
  onNavigateToAgents,
  onCreateNewChat
}: ChatAreaProps) {
  const [pendingMessage, setPendingMessage] = useState<string>('');

  const handleCreateNewChat = () => {
    console.log('🔧 ChatArea: handleCreateNewChat called with pendingMessage:', pendingMessage);
    if (onCreateNewChat && pendingMessage.trim()) {
      console.log('🔧 ChatArea: Calling onCreateNewChat with message:', pendingMessage.trim());
      onCreateNewChat(pendingMessage.trim());
      setPendingMessage('');
      console.log('🔧 ChatArea: onCreateNewChat completed, pendingMessage cleared');
    } else {
      console.log('🔧 ChatArea: onCreateNewChat not called - missing callback or empty message');
    }
  };

  const handleInputChange = (value: string) => {
    console.log('🔧 ChatArea: Input changed to:', value);
    setPendingMessage(value);
  };

  const handleSubmit = () => {
    console.log('🔧 ChatArea: Submit triggered with pendingMessage:', pendingMessage);
    if (pendingMessage.trim() && onCreateNewChat) {
      onCreateNewChat(pendingMessage.trim());
      setPendingMessage('');
    }
  };

  return (
    <div className={className}>

      {/* Chat transcript */}
      <div className="mt-6 space-y-2 max-h-[40vh] overflow-auto overscroll-contain pr-2">
        {messages.map((message, i) => (
          <ChatMessage key={i} message={message} />
        ))}
      </div>

      {/* Chat Input */}
      <ChatInput
        className="mt-6"
        position={position}
        onNavigateToAgents={onNavigateToAgents}
        onMakeAgentClick={handleSubmit}
        onInputChange={handleInputChange}
        value={pendingMessage}
      />
    </div>
  );
}
