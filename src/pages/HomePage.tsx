import React, { useEffect, useState } from 'react';

import { ChatArea } from '../components/chat/ChatArea';
import { BrandIcon } from '../components/universal/BrandIcon';
import { useChatStateStore } from '../stores/chatStateStore';
import { useMessageStore } from '../stores/messageStore';

interface HomePageProps {
  onNavigateToAgents?: () => void;
}

export function HomePage({ onNavigateToAgents }: HomePageProps) {
  const { createChat, setCurrentView } = useChatStateStore();
  const { sendMessage } = useMessageStore();
  const [currentTime, setCurrentTime] = useState(new Date());

  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentTime(new Date());
    }, 1000);

    return () => clearInterval(timer);
  }, []);

  const getTimeBasedGreeting = () => {
    const hour = currentTime.getHours();
    if (hour < 12) return 'Good morning';
    if (hour < 17) return 'Good afternoon';
    return 'Good evening';
  };

  const handleCreateNewChat = async (message: string) => {
    console.log('🚀 HomePage: Starting handleCreateNewChat with message:', message);

    try {
      // Create a new chat WITH the initial message
      console.log('🚀 HomePage: Creating new chat...');
      const chatId = await createChat(message); // Pass the message here
      console.log('🚀 HomePage: Chat created with ID:', chatId);

      // Navigate to chat view immediately after creating the chat
      console.log('🚀 HomePage: Navigating to chat view...');
      setCurrentView('chat');
      console.log('🚀 HomePage: Navigation to chat view completed');

      // The createChat function now handles triggering the AI response
      console.log('🚀 HomePage: Chat creation completed successfully');
    } catch (error) {
      console.error('🚀 HomePage: Failed to create chat:', error);
      // TODO: Show error message to user
    }
  };

  return (
    <div className="flex flex-col items-center justify-center h-full p-8 relative overflow-hidden">
      {/* Clean gradient background */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none z-0">
        <div className="absolute inset-0 bg-gradient-to-br from-emerald-50/40 via-cyan-50/20 to-blue-50/40 dark:from-emerald-950/20 dark:via-cyan-950/10 dark:to-blue-950/20"></div>
      </div>
      <div className="w-full max-w-4xl space-y-8 relative z-10">
        {/* Hero Section */}
        <div className="text-center space-y-6 animate-fade-in-up">
          <div className="flex items-baseline justify-center gap-6">
            <div className="animate-float">
              <BrandIcon />
            </div>
            <h1 className="text-3xl md:text-4xl font-light bg-gradient-to-r from-emerald-600 via-cyan-600 to-blue-600 dark:from-emerald-400 dark:via-cyan-400 dark:to-blue-400 bg-clip-text text-transparent leading-relaxed tracking-tight animate-pulse">
              {getTimeBasedGreeting()}, Allen
            </h1>
          </div>
        </div>

        {/* Chat Area with enhanced styling */}
        <div className="gradient-border animate-fade-in-up" style={{ animationDelay: '0.2s' }}>
          <ChatArea
            messages={[]}
            position="top"
            onNavigateToAgents={onNavigateToAgents}
            onCreateNewChat={handleCreateNewChat}
          />
        </div>

        <div className="mt-10 text-center animate-fade-in-up" style={{ animationDelay: '0.4s' }}>
          <div className="glass-light inline-flex items-center gap-2 px-4 py-2 rounded-full border border-white/20 text-xs text-neutral-500 dark:text-neutral-400">
            <span className="w-2 h-2 bg-green-500 rounded-full animate-pulse"></span>
            Dev Tools: Press{' '}
            <kbd className="px-2 py-1 bg-white/50 dark:bg-neutral-800/50 rounded text-xs font-mono border border-neutral-300/50">
              ⌘D
            </kbd>{' '}
            to open developer console
          </div>
        </div>
      </div>
    </div>
  );
}
