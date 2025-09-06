import React, { useEffect, useState } from 'react';

import { ChatArea } from '../components/chat/ChatArea';
import { BrandIcon } from '../components/universal/BrandIcon';
import { useChatStateStore } from '../stores/chatStateStore';
import { useMessageStore } from '../stores/messageStore';
import { useAgentStore } from '../stores/agentStore';

interface HomePageProps {
  onNavigateToAgents?: () => void;
}

export function HomePage({ onNavigateToAgents }: HomePageProps) {
  const { createChat, setActiveChat } = useChatStateStore();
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
      setActiveChat(chatId, 'chat');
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
      {/* Abstract flowing waves background */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none z-0">
        {/* Base gradient */}
        <div className="absolute inset-0 bg-gradient-to-br from-neutral-200 via-neutral-100 to-neutral-200 dark:from-emerald-950/20 dark:via-cyan-950/10 dark:to-blue-950/20"></div>

        {/* Top left flowing waves */}
        <div className="absolute top-0 left-[-100%] w-[300%] h-60 opacity-25 dark:opacity-30">
          <svg
            width="100%"
            height="240"
            viewBox="0 0 3600 240"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            className="animate-wave-flow"
            preserveAspectRatio="none"
          >
            <defs>
              <linearGradient id="topWaveGradient" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#10b981" stopOpacity="1" />
                <stop offset="50%" stopColor="#06b6d4" stopOpacity="0.8" />
                <stop offset="100%" stopColor="#3b82f6" stopOpacity="0.6" />
              </linearGradient>
            </defs>
            <path
              d="M0,140 Q300,80 600,100 Q900,50 1200,80 Q1500,110 1800,70 Q2100,100 2400,90 Q2700,60 3000,85 Q3300,110 3600,65 L3600,0 L0,0 Z"
              fill="url(#topWaveGradient)"
            />
            <path
              d="M0,170 Q450,100 750,130 Q1050,80 1350,110 Q1650,140 1950,100 Q2250,130 2550,120 Q2850,90 3150,115 Q3450,140 3600,95 L3600,0 L0,0 Z"
              fill="url(#topWaveGradient)"
              opacity="0.7"
            />
            <path
              d="M0,200 Q600,130 900,160 Q1200,110 1500,140 Q1800,170 2100,130 Q2400,160 2700,150 Q3000,120 3300,145 Q3600,170 3600,125 L3600,0 L0,0 Z"
              fill="url(#topWaveGradient)"
              opacity="0.5"
            />
          </svg>
        </div>

        {/* Bottom right flowing waves */}
        <div className="absolute bottom-0 left-[-100%] w-[300%] h-60 opacity-25 dark:opacity-30">
          <svg
            width="100%"
            height="240"
            viewBox="0 0 3600 240"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            className="animate-wave-flow"
            style={{ animationDelay: '2s' }}
            preserveAspectRatio="none"
          >
            <defs>
              <linearGradient id="bottomWaveGradient" x1="100%" y1="100%" x2="0%" y2="0%">
                <stop offset="0%" stopColor="#3b82f6" stopOpacity="1" />
                <stop offset="50%" stopColor="#06b6d4" stopOpacity="0.8" />
                <stop offset="100%" stopColor="#10b981" stopOpacity="0.6" />
              </linearGradient>
            </defs>
            <path
              d="M3600,100 Q3000,160 2400,140 Q1800,120 1200,150 Q600,180 0,155 L0,240 L3600,240 Z"
              fill="url(#bottomWaveGradient)"
            />
            <path
              d="M3600,70 Q2700,130 2100,110 Q1500,90 900,120 Q300,150 0,125 L0,240 L3600,240 Z"
              fill="url(#bottomWaveGradient)"
              opacity="0.7"
            />
            <path
              d="M3600,40 Q2400,100 1800,80 Q1200,60 600,90 Q150,120 0,95 L0,240 L3600,240 Z"
              fill="url(#bottomWaveGradient)"
              opacity="0.5"
            />
          </svg>
        </div>
      </div>
      <div className="w-full max-w-4xl space-y-8 relative">
        {/* Hero Section */}
        <div className="text-center space-y-6 animate-fade-in-up">
          <div className="flex justify-center gap-6">
            <div className="animate-float]">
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
