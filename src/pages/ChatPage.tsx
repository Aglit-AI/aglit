import React from 'react';
import { ChatView } from '../components/chat/ChatView';
import { Chat, Provider } from '../components/types';
import { Download, Settings } from 'lucide-react';
import { useChatStateStore } from '../stores/chatStateStore';
import { ChatSettingsDialog } from '../components/chat/ChatSettingsDialog';

interface ChatPageProps {
  chat: Chat;
  onBack: () => void;
  provider: Provider;
  onProviderChange: (provider: Provider) => void;
  onSettingsClick?: () => void;
}

export function ChatPage({
  chat,
  onBack,
  provider,
  onProviderChange,
  onSettingsClick,
}: ChatPageProps) {
  const [showSettings, setShowSettings] = React.useState(false);
  
  console.log('🔄 [CHAT-PAGE] Rendering ChatPage with chat:', chat?.id, chat?.title);
  
  // Early return with error state if chat is null/undefined
  if (!chat) {
    console.error('🔄 [CHAT-PAGE] ERROR: No chat provided to ChatPage');
    return (
      <div className="flex flex-col items-center justify-center h-full p-4">
        <div className="text-center">
          <h2 className="text-xl font-semibold text-warm-900 dark:text-dark-bg-800 mb-2">
            Chat Not Found
          </h2>
          <p className="text-warm-600 dark:text-dark-surface-600 mb-4">
            The requested chat could not be loaded.
          </p>
          <button
            onClick={onBack}
            className="px-4 py-2 bg-warm-200 hover:bg-warm-300 dark:bg-dark-surface-300 dark:hover:bg-dark-surface-400 text-warm-900 dark:text-dark-bg-800 rounded-lg transition-colors"
          >
            Back to Home
          </button>
        </div>
      </div>
    );
  }
  
  const handleSettingsClick = () => {
    setShowSettings(true);
  };

  const handleCloseSettings = () => {
    setShowSettings(false);
  };
  
  const handleExport = () => {
    const exportData = {
      chatId: chat.id,
      title: chat.title,
      createdAt: chat.createdAt,
      updatedAt: chat.updatedAt,
      messages: chat.messages.map((message, index) => ({
        index,
        role: message.role,
        content: message.rawContent || message.content, // Use raw content for export if available, fallback to cleaned content
        // proposedActions now parsed dynamically from content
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
        <div className="flex items-center gap-4 flex-1 min-w-0">
          <h1 className="text-lg font-semibold text-warm-900 dark:text-dark-bg-800 truncate">
            {chat.title || 'Chat'}
          </h1>
        </div>
        
        <div className="flex items-center gap-2">
          <button
            onClick={handleSettingsClick}
            className="flex items-center gap-2 px-3 py-2 bg-warm-100 dark:bg-dark-surface-200 hover:bg-warm-200 dark:hover:bg-dark-surface-300 text-warm-700 dark:text-dark-surface-700 rounded-lg transition-colors"
            title="Chat settings"
          >
            <Settings size={16} />
            Settings
          </button>
          <button
            onClick={handleExport}
            className="flex items-center gap-2 px-3 py-2 bg-warm-100 dark:bg-dark-surface-200 hover:bg-warm-200 dark:hover:bg-dark-surface-300 text-warm-700 dark:text-dark-surface-700 rounded-lg transition-colors"
            title="Export conversation as JSON"
          >
            <Download size={16} />
            Export
          </button>
        </div>
      </div>
      
      {/* Chat Content */}
      <div className="flex-1 overflow-hidden">
        <ChatView
          chatId={chat.id}
          title={chat.title}
          messages={chat.messages}
          onBack={onBack}
          isBrowserActive={chat.isBrowserActive}
          onSettingsClick={onSettingsClick}
        />
      </div>

      {/* Chat Settings Dialog */}
      <ChatSettingsDialog
        isOpen={showSettings}
        onClose={handleCloseSettings}
        chatId={chat.id}
        currentTitle={chat.title}
        onNavigateHome={onBack}
      />
    </div>
  );
}
