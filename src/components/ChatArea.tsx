import React from 'react';
import { ChatMessage } from './ChatMessage';
import { ChatInput } from './ChatInput';
import { Message, Provider } from './types';

interface ChatAreaProps {
  messages: Message[];
  onSendMessage: (_message: string) => void;
  provider: Provider;
  onProviderChange: (_provider: Provider) => void;
  selectedModel: string;
  onModelChange: (_model: string) => void;
  className?: string;
  position?: 'top' | 'bottom';
  connected?: boolean;
}

export function ChatArea({ 
  messages, 
  onSendMessage, 
  provider, 
  onProviderChange, 
  selectedModel,
  onModelChange,
  className = "",
  position = "bottom",
  connected = false
}: ChatAreaProps) {
  return (
    <div className={`flex flex-col h-full ${className}`}>
      {/* Chat transcript */}
      <div className="flex-1 min-h-0 space-y-2 overflow-auto pt-8 pb-8">
        {messages.map((message, i) => (
          <ChatMessage key={i} message={message} />
        ))}
      </div>

      {/* Separator */}
      <hr className="border-[#2b2b2e] my-2" />

      {/* Chat Input */}
      <ChatInput
        onSendMessage={onSendMessage}
        provider={provider}
        onProviderChange={onProviderChange}
        selectedModel={selectedModel}
        onModelChange={onModelChange}
        className="mt-2"
        position={position}
        showBorder={!connected}
      />
    </div>
  );
}
