import React, { useState } from 'react';

import { Message } from '../../../shared/types/message-types';
import { ChatInput } from './ChatInput';
import { ChatMessage } from './ChatMessage';

interface ChatAreaProps {
  messages: Message[];
  className?: string;
  position?: 'top' | 'bottom';
  onNavigateToAgents?: () => void;
  onCreateNewChat?: (message: string) => void;
}

export function ChatArea({
  messages,
  className = '',
  position = 'bottom',
  onNavigateToAgents,
  onCreateNewChat,
}: ChatAreaProps) {
  const [pendingMessage, setPendingMessage] = useState<string>('');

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
          .filter(message => !message.isHiddenFromUser && message.type !== 'tool') // Hide hidden messages and tool envelopes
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
