import React, { useState } from 'react';
import { useChatRouter } from '../../router/chat-router';
import { Message } from '../types';
import { ModelSelector } from './ModelSelector';

export function ChatRouterExample() {
  const chatRouter = useChatRouter();
  const [searchQuery, setSearchQuery] = useState('');
  const [newChatMessage, setNewChatMessage] = useState('');
  const [selectedModel, setSelectedModel] = useState(chatRouter.getSelectedModel());

  // Get current state
  const currentChat = chatRouter.getCurrentChat();
  const allChats = chatRouter.getAllChats();
  const chatStats = chatRouter.getChatStats();
  const currentView = chatRouter.getCurrentView();

  const handleCreateChat = () => {
    if (newChatMessage.trim()) {
      const chatId = chatRouter.createChat(newChatMessage);
      console.log('Created new chat:', chatId);
      setNewChatMessage('');
    }
  };

  const handleAddMessage = () => {
    if (currentChat && newChatMessage.trim()) {
      const message: Message = {
        role: 'user',
        content: newChatMessage
      };
      
      const success = chatRouter.addMessageToCurrentChat(message);
      if (success) {
        console.log('Message added to current chat');
        setNewChatMessage('');
      }
    }
  };

  const handleSearchChats = () => {
    const results = chatRouter.searchChats(searchQuery);
    console.log('Search results:', results);
  };

  const handleExportChat = () => {
    if (currentChat) {
      const exportedChat = chatRouter.exportChat(currentChat.id);
      if (exportedChat) {
        console.log('Exported chat:', exportedChat);
        // You could download this as JSON or send it somewhere
      }
    }
  };

  const handleDuplicateChat = () => {
    if (currentChat) {
      const newChatId = chatRouter.duplicateChat(currentChat.id);
      if (newChatId) {
        console.log('Duplicated chat:', newChatId);
        chatRouter.selectChat(newChatId);
      }
    }
  };

  const handleModelSelect = (modelId: string) => {
    setSelectedModel(modelId);
    chatRouter.setSelectedModel(modelId);
  };

  return (
    <div className="p-6 space-y-6">
      <h2 className="text-2xl font-bold">Chat Router Example</h2>
      
      {/* Current State Display */}
      <div className="bg-gray-100 p-4 rounded-lg">
        <h3 className="text-lg font-semibold mb-2">Current State</h3>
        <div className="grid grid-cols-2 gap-4 text-sm">
          <div>
            <strong>Current View:</strong> {currentView}
          </div>
          <div>
            <strong>Provider:</strong> {chatRouter.getCurrentProvider()}
          </div>
          <div>
            <strong>Model:</strong> {selectedModel}
          </div>
          <div>
            <strong>Total Chats:</strong> {chatStats.totalChats}
          </div>
          <div>
            <strong>Total Messages:</strong> {chatStats.totalMessages}
          </div>
          <div>
            <strong>Current Chat:</strong> {currentChat?.title || 'None'}
          </div>
        </div>
      </div>

      {/* Model Selection */}
      <div className="space-y-4">
        <h3 className="text-lg font-semibold">Model Selection</h3>
        <ModelSelector
          selectedModel={selectedModel}
          onModelSelect={handleModelSelect}
          provider={chatRouter.getCurrentProvider()}
        />
      </div>

      {/* Chat Management */}
      <div className="space-y-4">
        <h3 className="text-lg font-semibold">Chat Management</h3>
        
        <div className="flex gap-2">
          <input
            type="text"
            value={newChatMessage}
            onChange={(e) => setNewChatMessage(e.target.value)}
            placeholder="Enter message for new chat"
            className="flex-1 px-3 py-2 border border-gray-300 rounded-md"
          />
          <button
            onClick={handleCreateChat}
            className="px-4 py-2 bg-blue-500 text-white rounded-md hover:bg-blue-600"
          >
            Create Chat
          </button>
        </div>

        {currentChat && (
          <div className="flex gap-2">
            <button
              onClick={handleAddMessage}
              className="px-4 py-2 bg-green-500 text-white rounded-md hover:bg-green-600"
            >
              Add Message
            </button>
            <button
              onClick={handleExportChat}
              className="px-4 py-2 bg-purple-500 text-white rounded-md hover:bg-purple-600"
            >
              Export Chat
            </button>
            <button
              onClick={handleDuplicateChat}
              className="px-4 py-2 bg-orange-500 text-white rounded-md hover:bg-orange-600"
            >
              Duplicate Chat
            </button>
          </div>
        )}
      </div>

      {/* Search */}
      <div className="space-y-4">
        <h3 className="text-lg font-semibold">Search Chats</h3>
        <div className="flex gap-2">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search chats..."
            className="flex-1 px-3 py-2 border border-gray-300 rounded-md"
          />
          <button
            onClick={handleSearchChats}
            className="px-4 py-2 bg-gray-500 text-white rounded-md hover:bg-gray-600"
          >
            Search
          </button>
        </div>
      </div>

      {/* Chat List */}
      <div className="space-y-4">
        <h3 className="text-lg font-semibold">All Chats ({allChats.length})</h3>
        <div className="space-y-2">
          {allChats.map((chat) => (
            <div
              key={chat.id}
              className={`p-3 border rounded-lg cursor-pointer hover:bg-gray-50 ${
                currentChat?.id === chat.id ? 'border-blue-500 bg-blue-50' : 'border-gray-200'
              }`}
              onClick={() => chatRouter.selectChat(chat.id)}
            >
              <div className="font-medium">{chat.title}</div>
              <div className="text-sm text-gray-600">
                {chat.messages.length} messages • {chat.createdAt.toLocaleDateString()}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* View Navigation */}
      <div className="space-y-4">
        <h3 className="text-lg font-semibold">Navigation</h3>
        <div className="flex gap-2">
          <button
            onClick={() => chatRouter.setCurrentView('home')}
            className={`px-4 py-2 rounded-md ${
              currentView === 'home' ? 'bg-blue-500 text-white' : 'bg-gray-200'
            }`}
          >
            Home
          </button>
          <button
            onClick={() => chatRouter.setCurrentView('agents')}
            className={`px-4 py-2 rounded-md ${
              currentView === 'agents' ? 'bg-blue-500 text-white' : 'bg-gray-200'
            }`}
          >
            Agents
          </button>
          <button
            onClick={() => chatRouter.setCurrentView('chat')}
            className={`px-4 py-2 rounded-md ${
              currentView === 'chat' ? 'bg-blue-500 text-white' : 'bg-gray-200'
            }`}
          >
            Chat
          </button>
        </div>
      </div>
    </div>
  );
}
