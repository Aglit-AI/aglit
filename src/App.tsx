import React, { useState, useEffect } from "react";
import { flushSync } from "react-dom";
import {
  Background,
  Sidebar,
  Message,
  Provider,
  Chat
} from "./components";
import { HomePage, ChatListPage, ChatPage } from "./pages";

declare global {
  interface Window { 
    api: {
      chat: (_args: { provider: "openai"|"anthropic", messages: {role:"user"|"assistant"|"system", content:string}[], model?: string }) => Promise<{ text: string }>,
      onChatStream: (callback: (data: { text: string, done: boolean }) => void) => void,
      removeChatStreamListener: () => void
    },
    electronAPI: {
      chat: (_args: { provider: "openai"|"anthropic", messages: {role:"user"|"assistant"|"system", content:string}[], model?: string }) => Promise<{ text: string }>,
      onChatStream: (callback: (data: { text: string, done: boolean }) => void) => void,
      removeChatStreamListener: () => void
    }
  } 
}

type View = 'home' | 'chat-list' | 'chat';

// Enterprise Desktop mock styled with a16z pattern background + e2e chat wiring
export default function EnterpriseDesktopHome() {
  const [currentView, setCurrentView] = useState<View>('home');
  const [currentChatId, setCurrentChatId] = useState<string | null>(null);
  const [agent, setAgent] = useState("Executive Assistant");
  const [provider, setProvider] = useState<Provider>("openai");
  const [chats, setChats] = useState<Chat[]>([]);
  const [forceUpdate, setForceUpdate] = useState(0);


  // Get current chat
  const currentChat = currentChatId ? chats.find(chat => chat.id === currentChatId) : null;

  // Generate chat title from first user message
  const generateChatTitle = (firstMessage: string) => {
    const words = firstMessage.split(' ').slice(0, 5);
    return words.join(' ') + (firstMessage.split(' ').length > 5 ? '...' : '');
  };

  // Create new chat
  const createNewChat = (initialMessage?: string) => {
    const newChat: Chat = {
      id: Date.now().toString(),
      title: initialMessage ? generateChatTitle(initialMessage) : 'New Chat',
      messages: initialMessage ? [{ role: "user", content: initialMessage }] : [],
      createdAt: new Date(),
      updatedAt: new Date()
    };
    
    // Update chats and current chat ID immediately
    setChats(prev => [newChat, ...prev]);
    setCurrentChatId(newChat.id);
    setCurrentView('chat');
    
    // If there's an initial message, send it to get a response
    if (initialMessage) {
      // Use a longer timeout to ensure state updates are processed
      setTimeout(() => {
        console.log('Sending initial message:', initialMessage, 'to chat:', newChat.id);
        sendMessage(initialMessage, newChat.id);
      }, 200);
    }
  };

  // Send message in current chat
  const sendMessage = async (content: string, chatId?: string) => {
    console.log('sendMessage called with:', content);
    const targetChatId = chatId || currentChatId;
    console.log('targetChatId:', targetChatId);
    if (!targetChatId) {
      console.log('No targetChatId, returning');
      return;
    }

    const newMessage: Message = { role: "user", content };
    
    // Check if the message is already in the chat (from createNewChat)
    const currentChat = chats.find(chat => chat.id === targetChatId);
    if (!currentChat) return;
    
    const messageAlreadyExists = currentChat.messages.some(m => m.role === 'user' && m.content === content);
    
    if (!messageAlreadyExists) {
      // Update chat with new message
      setChats(prev => prev.map(chat => {
        if (chat.id === targetChatId) {
          const updatedMessages = [...chat.messages, newMessage];
          return {
            ...chat,
            title: chat.messages.length === 0 ? generateChatTitle(content) : chat.title,
            messages: updatedMessages,
            updatedAt: new Date()
          };
        }
        return chat;
      }));
    }

          // Add empty assistant message for streaming
      const assistantMessage: Message = { role: "assistant", content: "" };
      console.log('Adding assistant message to chat:', targetChatId);
      setChats(prev => {
        const updatedChats = prev.map(chat => {
          if (chat.id === targetChatId) {
            console.log('Updating chat messages:', [...chat.messages, assistantMessage]);
            return {
              ...chat,
              messages: [...chat.messages, assistantMessage],
              updatedAt: new Date()
            };
          }
          return chat;
        });
        console.log('Updated chats:', updatedChats);
        return updatedChats;
      });

    try {
      const currentChat = chats.find(chat => chat.id === targetChatId);
      if (!currentChat) return;

            // Get all messages including the new one (if it wasn't already added)
      const allMessages = messageAlreadyExists ? currentChat.messages : [...currentChat.messages, newMessage];
      
      // Remove any existing listeners first
      window.electronAPI.removeChatStreamListener();
      
      // Set up streaming listener BEFORE making the API call
      const streamHandler = (data: { text: string, done: boolean }) => {
        console.log('Stream data received:', data);
        if (data.done) {
          console.log('Stream done');
          window.electronAPI.removeChatStreamListener();
          return;
        }
        
        flushSync(() => {
          setChats(prev => {
            const updatedChats = prev.map(chat => {
              if (chat.id === targetChatId) {
                const updatedMessages = [...chat.messages];
                const lastMessage = updatedMessages[updatedMessages.length - 1];
                if (lastMessage && lastMessage.role === 'assistant') {
                  // Create a new message object to avoid mutation
                  updatedMessages[updatedMessages.length - 1] = {
                    ...lastMessage,
                    content: lastMessage.content + data.text
                  };
                  console.log('Updated message content:', updatedMessages[updatedMessages.length - 1].content);
                }
                return {
                  ...chat,
                  messages: updatedMessages,
                  updatedAt: new Date()
                };
              }
              return chat;
            });
            console.log('Chats after update:', updatedChats);
            return updatedChats;
          });
        });
      };
      
      console.log('Setting up streaming listener for chat:', targetChatId);
      window.electronAPI.onChatStream(streamHandler);
      console.log('Streaming listener set up successfully');

      console.log('Streaming listener set up, calling API with:', { provider, messages: allMessages });
      
      // Add a timeout to check if streaming is working
      const streamTimeout = setTimeout(() => {
        console.log('No streaming data received within 5 seconds - checking if API call is working');
      }, 5000);
      
      try {
        console.log('About to call window.electronAPI.chat...');
        const result = await window.electronAPI.chat({
          provider,
          messages: allMessages.map(m => ({ role: m.role, content: m.content })),
        });
        console.log('API call completed with result:', result);
        clearTimeout(streamTimeout);
      } catch (error) {
        console.error('API call failed:', error);
        clearTimeout(streamTimeout);
        throw error;
      }
    } catch (err: unknown) {
      window.api.removeChatStreamListener();
      const errorMessage: Message = { 
        role: "assistant", 
        content: "⚠️ " + (err instanceof Error ? err.message : "Request failed") 
      };
      
      setChats(prev => prev.map(chat => {
        if (chat.id === currentChatId) {
          const messages = chat.messages.filter(m => m.role === 'user' || (m.role === 'assistant' && m.content !== ''));
          return {
            ...chat,
            messages: [...messages, errorMessage],
            updatedAt: new Date()
          };
        }
        return chat;
      }));
    }
  };

  // Handle sidebar navigation
  const handleSidebarClick = (view: View) => {
    if (view === 'chat-list') {
      setCurrentView('chat-list');
      setCurrentChatId(null);
    } else if (view === 'home') {
      setCurrentView('home');
      setCurrentChatId(null);
    }
  };

  // Handle chat selection
  const handleSelectChat = (chatId: string) => {
    setCurrentChatId(chatId);
    setCurrentView('chat');
  };

  // Handle back from chat
  const handleBackFromChat = () => {
    setCurrentView('chat-list');
    setCurrentChatId(null);
  };

  return (
    <div
      className="relative flex h-screen text-zinc-100"
      style={{ 
        fontFamily: "Inter Tight, Inter, ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
      }}
    >
      {/* Background */}
      <Background />

      {/* Sidebar */}
      <Sidebar onNavigate={handleSidebarClick} currentView={currentView} />

      {/* Main Content */}
      <main className="flex-1 overflow-hidden">
        {currentView === 'home' && (
          <div className="h-full">
            <HomePage
              onSendMessage={(message) => createNewChat(message)}
              provider={provider}
              onProviderChange={setProvider}
              agent={agent}
              onAgentChange={setAgent}
            />
          </div>
        )}

        {currentView === 'chat-list' && (
          <div className="h-full">
            <ChatListPage
              chats={chats}
              onSelectChat={handleSelectChat}
              onCreateNewChat={createNewChat}
            />
          </div>
        )}

        {currentView === 'chat' && currentChat && (
          <div className="h-full">
            <ChatPage
              chat={currentChat}
              onSendMessage={sendMessage}
              onBack={handleBackFromChat}
              provider={provider}
              onProviderChange={setProvider}
              agent={agent}
              onAgentChange={setAgent}
            />
          </div>
        )}
      </main>
    </div>
  );
}
