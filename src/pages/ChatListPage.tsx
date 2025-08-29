import React from 'react';
import { Plus, MessageSquare, Clock, Search } from 'lucide-react';
import { Chat } from '../components/types';
import { PageLayout } from '../components/PageLayout';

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

  const handleNewChatClick = () => {
    console.log('🎯 New Chat button clicked!');
    onCreateNewChat();
  };

  const handleChatClick = (chatId: string) => {
    console.log('🎯 Chat clicked:', chatId);
    onSelectChat(chatId);
  };

  const handleContainerClick = (e: React.MouseEvent) => {
    console.log('🎯 Container clicked at:', e.clientX, e.clientY);
  };

  return (
    <PageLayout
      title="Chats"
      Icon={MessageSquare as any}
      actions={(
        <button onClick={handleNewChatClick} className="flex items-center gap-2 px-4 py-2 rounded-full bg-gradient-to-r from-[#1A1A1A] to-[#333] text-white shadow-lg hover:shadow-xl transition transform hover:-translate-y-0.5">
          <Plus size={16} /> New Chat
        </button>
      )}
    >
      <div className="flex-1" onClick={handleContainerClick}>
        {chats.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-center">
            <MessageSquare size={64} className="text-warm-400 mb-6" />
            <h2 className="text-xl font-semibold text-warm-900 dark:text-dark-bg-800 mb-3">No chats yet</h2>
            <p className="text-warm-600 dark:text-dark-surface-600 mb-6 max-w-md">
              Start your first conversation to get help with debugging, monitoring, and system analysis.
            </p>
            <button
              onClick={handleNewChatClick}
              className="flex items-center gap-2 px-6 py-3 rounded-full bg-gradient-to-r from-[#1A1A1A] to-[#333] text-white shadow-lg hover:shadow-xl transition transform hover:-translate-y-0.5"
            >
              <Plus size={16} />
              <span>Start New Chat</span>
            </button>
          </div>
        ) : (
          <div className="space-y-3 mt-4">
            {chats.map((chat) => (
              <div
                key={chat.id}
                className="w-full p-4 rounded-xl border border-[#2b2b2e] bg-[#141418]/50 hover:bg-[#141418]/80 hover:border-[#3b3b3e] transition-all duration-200 group cursor-pointer"
                onClick={() => handleChatClick(chat.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleChatClick(chat.id);
                  }
                }}
                tabIndex={0}
                role="button"
                aria-label={`Open chat: ${chat.title}`}
              >
                <div className="flex items-start justify-between">
                  <div className="flex-1 min-w-0">
                    <h3 className="font-medium text-white group-hover:text-zinc-100 transition-colors line-clamp-2">
                      {chat.title}
                    </h3>
                    <div className="flex items-center gap-4 mt-2 text-sm text-zinc-500">
                      <div className="flex items-center gap-1">
                        <MessageSquare size={14} />
                        <span>{chat.messages.length} messages</span>
                      </div>
                      <div className="flex items-center gap-1">
                        <Clock size={14} />
                        <span>{formatDate(chat.updatedAt)}</span>
                      </div>
                    </div>
                  </div>
                  <div className="ml-4 opacity-0 group-hover:opacity-100 transition-opacity">
                    <Search size={16} className="text-zinc-500" />
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </PageLayout>
  );
}
