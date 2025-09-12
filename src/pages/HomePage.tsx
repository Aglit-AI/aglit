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
    <div className="flex flex-col items-center justify-center min-h-full py-8 px-8 relative overflow-hidden">
      {/* Soft wave background */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none z-0">
        <svg 
          className="absolute inset-0 w-full h-full" 
          viewBox="0 0 1200 800" 
          xmlns="http://www.w3.org/2000/svg" 
          preserveAspectRatio="xMidYMid slice"
        >
          <defs>
            <linearGradient id="waveGrad1" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#064e3b" stopOpacity="0.12"></stop>
              <stop offset="100%" stopColor="#0f766e" stopOpacity="0.18"></stop>
            </linearGradient>
            <linearGradient id="waveGrad2" x1="100%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#115e59" stopOpacity="0.15"></stop>
              <stop offset="100%" stopColor="#14b8a6" stopOpacity="0.08"></stop>
            </linearGradient>
            <linearGradient id="waveGrad3" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#042f2e" stopOpacity="0.08"></stop>
              <stop offset="100%" stopColor="#134e4a" stopOpacity="0.14"></stop>
            </linearGradient>
            <linearGradient id="waveGrad4" x1="100%" y1="100%" x2="0%" y2="0%">
              <stop offset="0%" stopColor="#0d9488" stopOpacity="0.12"></stop>
              <stop offset="100%" stopColor="#2dd4bf" stopOpacity="0.06"></stop>
            </linearGradient>
            <linearGradient id="waveGrad5" x1="0%" y1="100%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#1e40af" stopOpacity="0.10"></stop>
              <stop offset="100%" stopColor="#0ea5e9" stopOpacity="0.05"></stop>
            </linearGradient>
            <linearGradient id="waveGrad6" x1="50%" y1="0%" x2="50%" y2="100%">
              <stop offset="0%" stopColor="#065f46" stopOpacity="0.14"></stop>
              <stop offset="100%" stopColor="#10b981" stopOpacity="0.07"></stop>
            </linearGradient>
            <linearGradient id="waveGrad7" x1="0%" y1="50%" x2="100%" y2="50%">
              <stop offset="0%" stopColor="#1e3a8a" stopOpacity="0.09"></stop>
              <stop offset="100%" stopColor="#3730a3" stopOpacity="0.13"></stop>
            </linearGradient>
          </defs>

          {/* Japanese-style flowing waves */}
          
          {/* Main large wave - Japanese style with deep curves */}
          <path d="M0,400 C120,380 180,320 280,340 C380,360 420,300 520,280 C620,260 680,220 780,240 C880,260 920,200 1020,220 C1120,240 1200,280 1200,300 L1200,0 L0,0 Z" fill="url(#waveGrad1)" opacity="0.6">
            <animateTransform 
              attributeName="transform" 
              type="translate" 
              values="0,0; -30,20; 0,0" 
              dur="25s" 
              repeatCount="indefinite"
            />
          </path>
          
          {/* Secondary wave with foam-like crests */}
          <path d="M0,300 C150,280 200,240 350,260 C500,280 550,220 700,200 C850,180 900,140 1050,160 C1200,180 1200,200 1200,220 L1200,0 L0,0 Z" fill="url(#waveGrad2)" opacity="0.8">
            <animateTransform 
              attributeName="transform" 
              type="translate" 
              values="0,0; 40,-15; 0,0" 
              dur="30s" 
              repeatCount="indefinite"
            />
          </path>

          {/* Third wave layer with sharper curves */}
          <path d="M0,500 C200,460 300,420 500,450 C700,480 800,440 1000,420 C1100,410 1150,400 1200,420 L1200,0 L0,0 Z" fill="url(#waveGrad3)" opacity="0.5">
            <animateTransform 
              attributeName="transform" 
              type="translate" 
              values="0,0; -25,35; 0,0" 
              dur="35s" 
              repeatCount="indefinite"
            />
          </path>

          {/* Top accent wave */}
          <path d="M0,180 C100,160 180,120 280,140 C380,160 460,100 560,120 C660,140 740,80 840,100 C940,120 1020,60 1120,80 C1160,90 1200,100 1200,110 L1200,0 L0,0 Z" fill="url(#waveGrad4)" opacity="0.4">
            <animateTransform 
              attributeName="transform" 
              type="translate" 
              values="0,0; 20,-25; 0,0" 
              dur="40s" 
              repeatCount="indefinite"
            />
          </path>

          {/* Bottom wave layers */}
          <path d="M0,650 C200,630 300,590 500,620 C700,650 800,610 1000,590 C1100,580 1200,590 1200,600 L1200,800 L0,800 Z" fill="url(#waveGrad5)" opacity="0.7">
            <animateTransform 
              attributeName="transform" 
              type="translate" 
              values="0,0; -35,25; 0,0" 
              dur="32s" 
              repeatCount="indefinite"
            />
          </path>

          <path d="M0,720 C150,700 250,660 400,690 C550,720 650,680 800,660 C950,640 1050,620 1200,640 L1200,800 L0,800 Z" fill="url(#waveGrad6)" opacity="0.6">
            <animateTransform 
              attributeName="transform" 
              type="translate" 
              values="0,0; 45,15; 0,0" 
              dur="28s" 
              repeatCount="indefinite"
            />
          </path>

          {/* Deep bottom wave */}
          <path d="M0,760 C400,740 600,720 1000,750 C1100,760 1200,770 1200,780 L1200,800 L0,800 Z" fill="url(#waveGrad7)" opacity="0.3">
            <animateTransform 
              attributeName="transform" 
              type="translate" 
              values="0,0; -20,30; 0,0" 
              dur="45s" 
              repeatCount="indefinite"
            />
          </path>

          {/* Subtle foam circles - Japanese wave style */}
          <circle cx="300" cy="280" r="4" fill="url(#waveGrad2)" opacity="0.6">
            <animate attributeName="cy" values="280;270;280" dur="8s" repeatCount="indefinite"/>
            <animate attributeName="opacity" values="0.6;0.9;0.6" dur="8s" repeatCount="indefinite"/>
          </circle>
          <circle cx="600" cy="200" r="3" fill="url(#waveGrad4)" opacity="0.5">
            <animate attributeName="cy" values="200;190;200" dur="12s" repeatCount="indefinite"/>
            <animate attributeName="opacity" values="0.5;0.8;0.5" dur="12s" repeatCount="indefinite"/>
          </circle>
          <circle cx="900" cy="160" r="2.5" fill="url(#waveGrad1)" opacity="0.4">
            <animate attributeName="cy" values="160;150;160" dur="10s" repeatCount="indefinite"/>
            <animate attributeName="opacity" values="0.4;0.7;0.4" dur="10s" repeatCount="indefinite"/>
          </circle>
        </svg>
      </div>
      <div className="w-full max-w-4xl space-y-8 relative z-10">
        {/* Hero Section */}
        <div className="text-center space-y-4 animate-fade-in-up">
          <div className="flex justify-center gap-6">
            <BrandIcon />
            <h1 className="text-3xl md:text-4xl font-light text-neutral-900 dark:text-neutral-100 leading-relaxed tracking-tight">
              {getTimeBasedGreeting()}, Allen
            </h1>
          </div>
        </div>

        {/* Chat Area */}
        <div className="gradient-border animate-fade-in-up" style={{ animationDelay: '0.2s' }}>
          <ChatArea
            messages={[]}
            position="top"
            onNavigateToAgents={onNavigateToAgents}
            onCreateNewChat={handleCreateNewChat}
          />
        </div>

      </div>
    </div>
  );
}
