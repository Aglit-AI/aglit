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
    <div className="flex flex-col items-center justify-center h-full p-8 relative overflow-hidden">
      {/* Japanese Wave Background */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none z-0">
        <svg 
          className="absolute inset-0 w-full h-full" 
          viewBox="0 0 1200 675" 
          xmlns="http://www.w3.org/2000/svg" 
          role="img" 
          aria-label="Animated Japanese wave in blue to jade gradient"
          style={{ minHeight: '100%', minWidth: '100%' }}
          preserveAspectRatio="xMidYMid slice"
        >
          <defs>
            <linearGradient id="seaGrad" x1="0%" y1="0%" x2="100%" y2="0%" gradientUnits="objectBoundingBox">
              <stop offset="0%" stopColor="var(--bg1)"></stop>
              <stop offset="100%" stopColor="var(--bg2)"></stop>
            </linearGradient>
            <linearGradient id="crestGrad" x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#dffbf4" stopOpacity=".95"></stop>
              <stop offset="100%" stopColor="#a9f3e2" stopOpacity=".0"></stop>
            </linearGradient>
            <filter id="swell" x="-20%" y="-20%" width="140%" height="140%">
              <feTurbulence type="fractalNoise" baseFrequency="0.005 0.01" numOctaves="2" seed="7" result="noise">
                <animate attributeName="baseFrequency" dur="12s" values="0.006 0.012;0.004 0.009;0.006 0.012" repeatCount="indefinite"></animate>
              </feTurbulence>
              <feDisplacementMap in="SourceGraphic" in2="noise" scale="14" xChannelSelector="R" yChannelSelector="G">
                <animate attributeName="scale" dur="10s" values="12;18;12" repeatCount="indefinite"></animate>
              </feDisplacementMap>
            </filter>
            <filter id="grain" x="-20%" y="-20%" width="140%" height="140%">
              <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="1" seed="2" result="n"></feTurbulence>
              <feColorMatrix type="saturate" values="0"></feColorMatrix>
              <feComponentTransfer>
                <feFuncA type="table" tableValues="0 0 .06 .12 .08 0"></feFuncA>
              </feComponentTransfer>
              <feBlend in="SourceGraphic" in2="n" mode="soft-light"></feBlend>
            </filter>
            <clipPath id="oceanClip">
              <rect x="0" y="240" width="1200" height="500" rx="0"></rect>
            </clipPath>
          </defs>

          <g filter="url(#grain)">
            <path d="M0 120 C 200 100, 320 150, 520 128 S 980 160, 1200 120 L 1200 0 0 0 Z" fill="#f4fbff" opacity=".8"></path>
            <path d="M0 190 C 240 210, 380 160, 600 185 S 980 230, 1200 190 L 1200 0 0 0 Z" fill="#e9fcf7" opacity=".9"></path>
          </g>

          <g clipPath="url(#oceanClip)">
            <rect x="-50" y="220" width="1300" height="520" fill="url(#seaGrad)" opacity="0.3"></rect>
            <g opacity=".25">
              <linearGradient id="sheen" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="#ffffff" stopOpacity="0"></stop>
                <stop offset="50%" stopColor="#ffffff" stopOpacity=".55"></stop>
                <stop offset="100%" stopColor="#ffffff" stopOpacity="0"></stop>
              </linearGradient>
              <rect x="-1200" y="260" width="2400" height="260" fill="url(#sheen)">
                <animate attributeName="x" from="-1200" to="0" dur="18s" repeatCount="indefinite"></animate>
              </rect>
            </g>
          </g>

          <g filter="url(#swell)">
            <path fill="var(--wave3)" opacity="0.2">
              <animate attributeName="d" dur="8s" repeatCount="indefinite" values="M0,470 C180,450 260,430 420,450 C580,470 720,510 900,490 C1040,475 1120,460 1200,470 L1200,700 L0,700 Z;
                        M0,470 C180,460 260,440 420,455 C580,480 720,500 900,485 C1040,470 1120,455 1200,468 L1200,700 L0,700 Z;
                        M0,470 C180,450 260,430 420,450 C580,470 720,510 900,490 C1040,475 1120,460 1200,470 L1200,700 L0,700 Z"></animate>
            </path>
          </g>

          <g id="mainWave" transform="translate(0,0)">
            <path id="waveBody" fill="var(--wave1)" opacity="0.4" d="M0,520 
                 C 120,520 200,500 300,490
                 C 420,476 520,458 640,420
                 C 780,372 840,300 835,250
                 C 830,205 780,190 740,210
                 C 700,230 680,270 685,300
                 C 690,340 650,360 600,360
                 C 520,360 480,320 482,288
                 C 486,240 538,208 612,196
                 C 740,174 900,210 980,300
                 C 1060,388 1068,458 1030,508
                 C 980,572 860,600 720,612
                 C 520,630 280,610 0,600 Z"></path>

            <path fill="url(#crestGrad)" opacity=".3" d="M610,196 C 540,208 492,240 488,288 C 486,320 524,356 604,356 C 654,356 694,340 690,300 C 684,262 704,230 744,210 C 784,190 834,204 838,248 C 842,296 792,372 648,420 C 528,458 420,476 300,490 C 430,470 598,438 706,398 C 874,336 934,256 844,210 C 786,180 682,180 610,196 Z"></path>

            <g opacity=".75" fill="#e9fffb">
              <circle cx="720" cy="245" r="6"></circle>
              <circle cx="740" cy="235" r="4"></circle>
              <circle cx="758" cy="228" r="3.5"></circle>
              <circle cx="700" cy="258" r="4.5"></circle>
              <circle cx="682" cy="274" r="3.2"></circle>
              <circle cx="664" cy="294" r="2.8"></circle>
              <circle cx="648" cy="310" r="3.4"></circle>
              <circle cx="632" cy="326" r="2.6"></circle>
            </g>

            <animateTransform attributeName="transform" attributeType="XML" type="translate" values="0,0; 0,-6; 0,0; 0,4; 0,0" dur="9s" repeatCount="indefinite"></animateTransform>
          </g>

          <g filter="url(#swell)">
            <path fill="var(--wave2)" opacity=".3">
              <animate attributeName="d" dur="9s" repeatCount="indefinite" values="M0,590 C180,570 340,560 520,575 C700,590 860,625 1040,610 C1120,603 1160,596 1200,598 L1200,720 L0,720 Z;
                        M0,590 C180,575 340,565 520,578 C700,592 860,622 1040,608 C1120,600 1160,594 1200,596 L1200,720 L0,720 Z;
                        M0,590 C180,570 340,560 520,575 C700,590 860,625 1040,610 C1120,603 1160,596 1200,598 L1200,720 L0,720 Z"></animate>
            </path>
          </g>

          <g opacity=".18">
            <g>
              <circle cx="150" cy="420" r="2" fill="#ffffff">
                <animate attributeName="cy" values="420;410;420" dur="6s" repeatCount="indefinite"></animate>
                <animate attributeName="cx" values="150;180;150" dur="12s" repeatCount="indefinite"></animate>
              </circle>
              <circle cx="980" cy="455" r="1.8" fill="#ffffff">
                <animate attributeName="cy" values="455;445;455" dur="7s" repeatCount="indefinite"></animate>
                <animate attributeName="cx" values="980;940;980" dur="13s" repeatCount="indefinite"></animate>
              </circle>
            </g>
          </g>
        </svg>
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

      </div>
    </div>
  );
}
