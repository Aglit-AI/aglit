import React from 'react';
import { ChatMessage } from './ChatMessage';
import { ChatInput } from './ChatInput';
import { Message, Provider } from './types';

interface ChatAreaProps {
  messages: Message[];
  onSendMessage: (_message: string) => void;
  provider: Provider;
  onProviderChange: (_provider: Provider) => void;
  agent: string;
  onAgentChange: (_agent: string) => void;
  className?: string;
}

export function ChatArea({ 
  messages, 
  onSendMessage, 
  provider, 
  onProviderChange, 
  agent, 
  onAgentChange,
  className = "" 
}: ChatAreaProps) {
  return (
    <div className={className}>
      {/* Chat transcript */}
      <div className="mt-6 space-y-2 max-h-[40vh] overflow-auto pr-2">
        {messages.map((message, i) => (
          <ChatMessage key={i} message={message} />
        ))}
      </div>

      {/* Chat Input */}
      <ChatInput
        onSendMessage={onSendMessage}
        provider={provider}
        onProviderChange={onProviderChange}
        agent={agent}
        onAgentChange={onAgentChange}
        className="mt-6"
      />
    </div>
  );
}
