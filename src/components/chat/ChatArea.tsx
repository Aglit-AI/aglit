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
    if (onCreateNewChat && pendingMessage.trim()) {
      onCreateNewChat(pendingMessage.trim());
      setPendingMessage('');
    } else {
      console.log('🔧 ChatArea: onCreateNewChat not called - missing callback or empty message');
    }
  };

  const handleInputChange = (value: string) => {
    setPendingMessage(value);
  };

  const handleSubmit = () => {
    if (pendingMessage.trim() && onCreateNewChat) {
      onCreateNewChat(pendingMessage.trim());
      setPendingMessage('');
    }
  };

  return (
    <div className={className}>

      {/* Chat transcript */}
      <div className="mt-6 space-y-2 max-h-[40vh] overflow-auto overscroll-contain pr-2">
        {messages
          .filter(message => !message.isHiddenFromUser) // Hide messages marked as hidden from user
          .map((message, i) => (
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
