import React from 'react';
import { ChatView } from '../components/ChatView';
import { Chat, Provider } from '../components/types';

interface ChatPageProps {
  chat: Chat;
  onSendMessage: (message: string) => void;
  onBack: () => void;
  provider: Provider;
  onProviderChange: (provider: Provider) => void;
}

export function ChatPage({
  chat,
  onSendMessage,
  onBack,
  provider,
  onProviderChange,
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
        isBrowserActive={chat.isBrowserActive}
      />
    </div>
  );
}
