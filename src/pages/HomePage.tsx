import React from 'react';
import { BrandIcon } from '../components/universal/BrandIcon';
import { useChatStateStore } from '../stores/chatStateStore';

interface HomePageProps {
  onNavigateToAgents?: () => void;
}

export function HomePage({
  onNavigateToAgents,
}: HomePageProps) {
  const { chats, createChat, setCurrentView } = useChatStateStore();

  return (
    <div className="flex flex-col items-center justify-center min-h-screen p-8">
      <div className="w-full max-w-4xl space-y-8">
        {/* Header */}
        <div className="flex items-center justify-center gap-3">
          <BrandIcon />
          <h1 className="text-[40px] md:text-[48px] font-light tracking-tight text-warm-900 dark:text-dark-bg-800">Good afternoon, Allen</h1>
        </div>
        

        {/* Recent Chats */}
        {chats.length > 0 && (
          <div className="space-y-4">
            <h2 className="text-xl font-semibold text-warm-900 dark:text-dark-bg-800">Recent Conversations</h2>
            <div className="grid gap-3">
              {chats.slice(0, 5).map((chat) => (
                <button
                  key={chat.id}
                  onClick={() => {
                    setCurrentView('chat');
                  }}
                  className="text-left p-4 border border-warm-200 dark:border-dark-surface-400 rounded-lg hover:bg-warm-50 dark:hover:bg-dark-surface-300 transition-colors"
                >
                  <h3 className="font-medium text-warm-900 dark:text-dark-bg-800">{chat.title}</h3>
                  <p className="text-sm text-warm-600 dark:text-dark-surface-600 mt-1">
                    {chat.messages.length} messages • {new Date(chat.updatedAt).toLocaleDateString()}
                  </p>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Quick Chat Input */}
        <div className="space-y-4">
          <h2 className="text-xl font-semibold text-warm-900 dark:text-dark-bg-800">Start a Conversation</h2>
          <div className="flex gap-2">
            <input
              type="text"
              placeholder="What would you like to do today?"
              className="flex-1 px-4 py-3 border border-warm-300 dark:border-dark-surface-500 rounded-lg bg-white dark:bg-dark-surface-600 text-warm-900 dark:text-dark-bg-800 placeholder-warm-500 dark:placeholder-dark-surface-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  const target = e.target as HTMLInputElement;
                  if (target.value.trim()) {
                    const chatId = createChat(target.value.trim());
                    setCurrentView('chat');
                    target.value = '';
                  }
                }
              }}
            />
            <button
              onClick={() => {
                const input = document.querySelector('input') as HTMLInputElement;
                if (input && input.value.trim()) {
                  const chatId = createChat(input.value.trim());
                  setCurrentView('chat');
                  input.value = '';
                }
              }}
              className="px-6 py-3 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition"
            >
              Start Chat
            </button>
          </div>
        </div>

        <div className="mt-10 text-xs text-warm-600 dark:text-dark-surface-600">
          Tip: Press <span className="inline-flex items-center gap-1 border border-warm-300 dark:border-dark-surface-400 rounded px-1.5 py-0.5">⌘K</span> for commands.
        </div>
      </div>
    </div>
  );
}