import React, { useState, useEffect } from 'react';
import { ChatArea } from '../components/ChatArea';
import { CalendarView } from '../components/CalendarView';
import { DailySummary } from '../components/DailySummary';
import { BrandIcon } from '../components/BrandIcon';
import { useChatStore } from '../stores/chatStore';

interface HomePageProps {
  onSendMessage: (message: string) => void;
  provider: 'openai' | 'anthropic' | 'ollama';
  onProviderChange: (provider: 'openai' | 'anthropic' | 'ollama') => void;
  selectedModel: string;
  onModelChange: (model: string) => void;
}

export function HomePage({
  onSendMessage,
  provider,
  onProviderChange,
  selectedModel,
  onModelChange
}: HomePageProps) {
  // Sample events - in a real app, these would come from a calendar service
  const [events] = useState([
    {
      id: '1',
      title: 'Team Standup',
      start: new Date(new Date().setHours(9, 0, 0, 0)),
      end: new Date(new Date().setHours(9, 30, 0, 0)),
      backgroundColor: '#b71c2b',
      borderColor: '#b71c2b',
    },
    {
      id: '2',
      title: 'Product Review',
      start: new Date(new Date().setHours(14, 0, 0, 0)),
      end: new Date(new Date().setHours(15, 0, 0, 0)),
      backgroundColor: '#9c1c2a',
      borderColor: '#9c1c2a',
    },
    {
      id: '3',
      title: 'Client Meeting',
      start: new Date(new Date().setHours(16, 30, 0, 0)),
      end: new Date(new Date().setHours(17, 30, 0, 0)),
      backgroundColor: '#e0535f',
      borderColor: '#e0535f',
    },
  ]);

  // Use chat store
  const { 
    chats, 
    currentChatId, 
    sendMessage, 
    createChat, 
    setCurrentChat,
    provider: storeProvider,
    selectedModel: storeSelectedModel,
    setProvider: setStoreProvider,
    setSelectedModel: setStoreSelectedModel
  } = useChatStore();

  // Get current chat or create one if none exists
  const currentChat = currentChatId ? chats.find(chat => chat.id === currentChatId) : null;
  const messages = currentChat?.messages || [];

  // Initialize chat with greeting if no chat exists
  useEffect(() => {
    if (!currentChatId && chats.length === 0) {
      const chatId = createChat();
      setCurrentChat(chatId);
      
      // Add initial greeting message
      setTimeout(() => {
        const greetingMessage = {
          role: 'assistant' as const,
          content: `Good afternoon, Allen! 👋\n\nToday you have 3 meetings totaling 2.5 hours, including a Team Standup at 9:00 AM, Product Review at 2:00 PM, and Client Meeting at 4:30 PM. This week you'll also have a leadership review on OKRs and need to give a project update on Linear.\n\nShould I make any adjustments with your schedule?`
        };
        
        // Update the chat with the initial message
        const updatedChats = chats.map(chat => {
          if (chat.id === chatId) {
            return {
              ...chat,
              messages: [greetingMessage],
              updatedAt: new Date()
            };
          }
          return chat;
        });
        
        // Update the store
        useChatStore.setState({ chats: updatedChats });
      }, 0);
    }
  }, [currentChatId, chats.length, createChat, setCurrentChat]);

  // Handle sending messages using the store
  const handleSendMessage = async (content: string) => {
    if (!currentChatId) {
      const newChatId = createChat();
      setCurrentChat(newChatId);
      await sendMessage(content, newChatId);
    } else {
      await sendMessage(content, currentChatId);
    }
  };

  return (
    <div className="flex h-screen py-8">
      {/* Main content area - Calendar */}
      <div className="flex-1 flex flex-col ml-1">
        {/* Calendar section - takes up main area */}
        <div className="flex-1 rounded-[32px] overflow-hidden pr-6">
            <CalendarView className="h-full" events={events} />
        </div>
        

      </div>

      {/* Chat sidebar */}
      <div className="relative w-64">
        <div className="absolute -top-8 -bottom-8 -right-2 left-0 bg-[#141418]/90 border border-[#2b2b2e] overflow-hidden">
          <ChatArea
            messages={messages}
            onSendMessage={handleSendMessage}
            provider={storeProvider}
            onProviderChange={setStoreProvider}
            selectedModel={storeSelectedModel}
            onModelChange={setStoreSelectedModel}
            position="bottom"
            connected={true}
          />
        </div>
      </div>
    </div>
  );
}
