import React from 'react';
import { ChatView } from '../components/ChatView';
import { Chat, Provider } from '../components/types';

interface ChatPageProps {
  chat: Chat;
  onSendMessage: (message: string) => void;
  onBack: () => void;
  provider: Provider;
  onProviderChange: (provider: Provider) => void;
  selectedModel: string;
  onModelChange: (model: string) => void;
}

export function ChatPage({
  chat,
  onSendMessage,
  onBack,
  provider,
  onProviderChange,
  selectedModel,
  onModelChange
}: ChatPageProps) {
  return (
    <div className="flex flex-col h-full p-8">
      <ChatView
        chatId={chat.id}
        title={chat.title}
        messages={chat.messages}
        onSendMessage={onSendMessage}
        onBack={onBack}
        provider={provider}
        onProviderChange={onProviderChange}
        selectedModel={selectedModel}
        onModelChange={onModelChange}
        isBrowserActive={chat.isBrowserActive}
      />
    </div>
  );
}
