import React from 'react';
import { Plus, MessageSquare } from 'lucide-react';
import { Chat } from './types';

interface ChatListProps {
  chats: Chat[];
  onSelectChat: (chatId: string) => void;
  onNewChat: () => void;
}

export function ChatList({ chats, onSelectChat, onNewChat }: ChatListProps) {
  const formatDate = (date: Date) => {
    const now = new Date();
    const diff = now.getTime() - date.getTime();
    const days = Math.floor(diff / (1000 * 60 * 60 * 24));
    
    if (days === 0) {
      return 'Today';
    } else if (days === 1) {
      return 'Yesterday';
    } else if (days < 7) {
      return `${days} days ago`;
    } else {
      return date.toLocaleDateString();
    }
  };

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="p-4 border-b border-[#2b2b2e] bg-[#141418]/90">
        <div className="flex items-center justify-between">
          <h1 className="text-xl font-semibold text-white">All Chats</h1>
          <button
            onClick={onNewChat}
            className="p-2 rounded-lg bg-[#9c1c2a] text-white hover:bg-[#b71c2b] transition-colors"
          >
            <Plus size={20} />
          </button>
        </div>
      </div>

      {/* Chat List */}
      <div className="flex-1 overflow-auto">
        {chats.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-center p-8">
            <MessageSquare size={48} className="text-zinc-500 mb-4" />
            <h2 className="text-lg font-semibold text-white mb-2">No chats yet</h2>
            <p className="text-zinc-500 mb-4">Start your first conversation to get started.</p>
            <button
              onClick={onNewChat}
              className="px-4 py-2 rounded-lg bg-[#9c1c2a] text-white hover:bg-[#b71c2b] transition-colors"
            >
              New Chat
            </button>
          </div>
        ) : (
          <div className="p-4 space-y-2">
            {chats.map((chat) => (
              <button
                key={chat.id}
                onClick={() => onSelectChat(chat.id)}
                className="w-full p-4 rounded-lg border border-[#2b2b2e] bg-[#141418]/50 hover:bg-[#141418]/80 transition-colors text-left"
              >
                <div className="flex items-start justify-between">
                  <div className="flex-1 min-w-0">
                    <h3 className="font-medium text-white truncate">{chat.title}</h3>
                    <p className="text-sm text-zinc-500 mt-1">
                      {chat.messages.length} messages
                    </p>
                  </div>
                  <span className="text-xs text-zinc-600 ml-2">
                    {formatDate(chat.updatedAt)}
                  </span>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
