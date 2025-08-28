import React, { useState, useEffect } from 'react';
import { ChatArea } from '../components/ChatArea';
import { CalendarView } from '../components/CalendarView';
import { DailySummary } from '../components/DailySummary';
import { BrandIcon } from '../components/BrandIcon';
import { useChatStore } from '../stores/chatStore';

export function HomePage() {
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
    if (!currentChatId) {
      const timeOfDay = new Date().getHours() < 12 ? 'morning' : 
                       new Date().getHours() < 17 ? 'afternoon' : 'evening';
      
      const eventCount = events.length;
      const totalHours = events.reduce((total, event) => {
        const duration = (new Date(event.end).getTime() - new Date(event.start).getTime()) / (1000 * 60 * 60);
        return total + duration;
      }, 0);

      let greeting = `Good ${timeOfDay}, Allen! 👋\n\n`;

      if (eventCount > 0) {
        greeting += `Today you have ${eventCount} meeting${eventCount !== 1 ? 's' : ''} totaling ${totalHours.toFixed(1)} hours:\n\n`;
        
        events.forEach(event => {
          const start = new Date(event.start);
          const end = new Date(event.end);
          const duration = Math.round((end.getTime() - start.getTime()) / (1000 * 60));
          greeting += `• ${event.title} at ${start.toLocaleTimeString('en-US', { 
            hour: 'numeric', 
            minute: '2-digit',
            hour12: true 
          })} (${duration} minutes)\n`;
        });
        
        greeting += `\nYour next meeting is coming up soon.`;
      } else {
        greeting += `You have a clear schedule today with no meetings scheduled.`;
      }

      greeting += `\n\nShould I make any adjustments with your schedule?`;

      const chatId = createChat(undefined, greeting);
      setCurrentChat(chatId);
    }
  }, [currentChatId, createChat, setCurrentChat, events]);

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
      <div className="flex-1 flex flex-col pr-80">
        {/* Calendar section - takes up main area */}
        <div className="flex-1 rounded-[32px] overflow-hidden pr-2">
            <CalendarView className="h-full" events={events} />
        </div>
      </div>

      {/* Chat sidebar - absolutely positioned */}
      <div className="absolute top-0 right-0 w-80 h-full bg-[#141418] border-l border-[#2b2b2e] overflow-hidden">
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
  );
}
