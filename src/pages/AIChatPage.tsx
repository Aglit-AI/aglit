import React, { useEffect } from 'react';
import { useAIChatStore } from '../stores/aiChatStore';
import { AIChatView } from '../components/AIChatView';
import { Sidebar } from '../components/Sidebar';
import { PageLayout } from '../components/PageLayout';

export const AIChatPage: React.FC = () => {
  const { 
    chats, 
    currentChatId, 
    createChat, 
    setCurrentChat, 
    getCurrentChat 
  } = useAIChatStore();

  // Create a default chat if none exists
  useEffect(() => {
    if (chats.length === 0) {
      createChat('New Chat');
    }
  }, [chats.length, createChat]);

  const currentChat = getCurrentChat();

  const handleNewChat = async () => {
    await createChat('New Chat');
  };

  const handleChatSelect = (chatId: string) => {
    setCurrentChat(chatId);
  };

  return (
    <PageLayout>
      <div className="flex h-full">
        {/* Sidebar */}
        <Sidebar
          chats={chats.map(chat => ({
            id: chat.id,
            title: chat.title,
            lastMessage: chat.messages[chat.messages.length - 1]?.content || '',
            timestamp: chat.updatedAt
          }))}
          currentChatId={currentChatId}
          onNewChat={handleNewChat}
          onChatSelect={handleChatSelect}
        />

        {/* Main Chat Area */}
        <div className="flex-1 flex flex-col">
          {currentChat ? (
            <AIChatView chatId={currentChat.id} />
          ) : (
            <div className="flex-1 flex items-center justify-center">
              <div className="text-center">
                <h2 className="text-2xl font-semibold text-gray-900 dark:text-white mb-2">
                  Welcome to AI Chat
                </h2>
                <p className="text-gray-600 dark:text-gray-400 mb-4">
                  Start a new conversation or select an existing chat
                </p>
                <button
                  onClick={handleNewChat}
                  className="bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-lg transition-colors"
                >
                  New Chat
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </PageLayout>
  );
};
