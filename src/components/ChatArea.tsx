import React from 'react';
import { ChatMessage } from './ChatMessage';
import { ChatInput } from './ChatInput';
import { Message, Provider } from './types';

interface ChatAreaProps {
  messages: Message[];
  onSendMessage: (_message: string) => void;
  provider: Provider;
  onProviderChange: (_provider: Provider) => void;
  className?: string;
  position?: 'top' | 'bottom';
  onAgentToolsOverride?: (_tools: string[]) => void;
  onNavigateToAgents?: () => void;
}

export function ChatArea({ 
  messages, 
  onSendMessage, 
  provider, 
  onProviderChange, 
  className = "",
  position = "bottom",
  onAgentToolsOverride,
  onNavigateToAgents
}: ChatAreaProps) {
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
        onSendMessage={onSendMessage}
        provider={provider}
        onProviderChange={onProviderChange}
        className="mt-6"
        position={position}
        onAgentToolsOverride={onAgentToolsOverride}
        onNavigateToAgents={onNavigateToAgents}
      />
    </div>
  );
}
