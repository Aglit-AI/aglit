import React from 'react';
import { ChatList } from '../components/ChatList';
import { Chat } from '../components/types';

interface ChatListPageProps {
  chats: Chat[];
  onSelectChat: (chatId: string) => void;
  onCreateNewChat: () => void;
}

export function ChatListPage({
  chats,
  onSelectChat,
  onCreateNewChat
}: ChatListPageProps) {
  return (
    <div className="flex flex-col h-full">
      <div className="flex-1 overflow-hidden">
        <ChatList
          chats={chats}
          onSelectChat={onSelectChat}
          onNewChat={onCreateNewChat}
        />
      </div>
    </div>
  );
}
