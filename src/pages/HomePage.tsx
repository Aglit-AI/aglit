import React from 'react';
import { ChatArea } from '../components/chat/ChatArea';
import { BrandIcon } from '../components/universal/BrandIcon';
import { useChatStateStore } from '../stores/chatStateStore';
import { useMessageStore } from '../stores/messageStore';

interface HomePageProps {
  onNavigateToAgents?: () => void;
}

export function HomePage({
  onNavigateToAgents,
}: HomePageProps) {
  const { createChat, setCurrentView } = useChatStateStore();
  const { sendMessage } = useMessageStore();

  const handleCreateNewChat = async (message: string) => {
    console.log('🚀 HomePage: Starting handleCreateNewChat with message:', message);
    
    try {
      // Create a new chat WITHOUT the initial message (to avoid duplication)
      console.log('🚀 HomePage: Creating new chat...');
      const chatId = createChat(); // Don't pass the message here
      console.log('🚀 HomePage: Chat created with ID:', chatId);
      
      // Navigate to chat view immediately after creating the chat
      console.log('🚀 HomePage: Navigating to chat view...');
      setCurrentView('chat');
      console.log('🚀 HomePage: Navigation to chat view completed');
      
      // Now send the message to the backend so the model can respond
      // This will happen in the background while the user is already on the chat page
      console.log('🚀 HomePage: Sending initial message to backend...');
      sendMessage(message, chatId).catch(error => {
        console.error('🚀 HomePage: Failed to send initial message:', error);
        // TODO: Show error message to user
      });
      console.log('🚀 HomePage: Message sent to backend (async)');
    } catch (error) {
      console.error('🚀 HomePage: Failed to create chat:', error);
      // TODO: Show error message to user
    }
  };

  return (
    <div className="flex flex-col items-center justify-center min-h-screen p-8">
      <div className="w-full max-w-4xl space-y-8">
        {/* Header */}
        <div className="flex items-center justify-center gap-3">
          <BrandIcon />
          <h1 className="text-[40px] md:text-[48px] font-light tracking-tight text-warm-900 dark:text-dark-bg-800">Good afternoon, Allen</h1>
        </div>
        

        {/* Chat Area */}
        <ChatArea
          messages={[]}
          position="top"
          onNavigateToAgents={onNavigateToAgents}
          onCreateNewChat={handleCreateNewChat}
        />

        <div className="mt-10 text-xs text-warm-600 dark:text-dark-surface-600">
          Tip: Press <span className="inline-flex items-center gap-1 border border-warm-300 dark:border-dark-surface-400 rounded px-1.5 py-0.5">⌘K</span> for commands.
        </div>
      </div>
    </div>
  );
}