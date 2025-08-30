import React from 'react';
import { ChatView } from '../components/ChatView';
import { Chat, Provider } from '../components/types';
import { Download } from 'lucide-react';

interface ChatPageProps {
  chat: Chat;
  onSendMessage: (message: string) => void;
  onBack: () => void;
  provider: Provider;
  onProviderChange: (provider: Provider) => void;
  onSettingsClick?: () => void;
}

export function ChatPage({
  chat,
  onSendMessage,
  onBack,
  provider,
  onProviderChange,
  onSettingsClick,
}: ChatPageProps) {
  
  const handleExport = () => {
    const exportData = {
      chatId: chat.id,
      title: chat.title,
      createdAt: chat.createdAt,
      updatedAt: chat.updatedAt,
      messages: chat.messages.map((message, index) => ({
        index,
        role: message.role,
        content: message.rawContent || message.content, // Use raw content for export if available
        cleanedContent: message.content, // Also include the cleaned content for reference
        proposedActions: message.proposedActions,
        toolExecutions: message.toolExecutions,
        confidence: message.confidence,
        isLoading: message.isLoading
      }))
    };
    
    const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `chat-${chat.id}-${new Date().toISOString().split('T')[0]}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center justify-between p-4 border-b border-warm-200 dark:border-dark-surface-400 bg-white dark:bg-dark-surface-100">
        <div className="flex items-center gap-4">
          <h1 className="text-lg font-semibold text-warm-900 dark:text-dark-bg-800">
            {chat.title || 'Chat'}
          </h1>
        </div>
        
        <button
          onClick={handleExport}
          className="flex items-center gap-2 px-3 py-2 bg-warm-100 dark:bg-dark-surface-200 hover:bg-warm-200 dark:hover:bg-dark-surface-300 text-warm-700 dark:text-dark-surface-700 rounded-lg transition-colors"
          title="Export conversation as JSON"
        >
          <Download size={16} />
          Export
        </button>
      </div>
      
      {/* Chat Content */}
      <div className="flex-1 overflow-hidden">
        <ChatView
          chatId={chat.id}
          title={chat.title}
          messages={chat.messages}
          onSendMessage={onSendMessage}
          onBack={onBack}
          provider={provider}
          onProviderChange={onProviderChange}
          isBrowserActive={chat.isBrowserActive}
          onSettingsClick={onSettingsClick}
        />
      </div>
    </div>
  );
}
