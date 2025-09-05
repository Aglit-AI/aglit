import React from 'react';

import { Download, Settings } from 'lucide-react';

import { ChatSettingsDialog } from '../components/chat/ChatSettingsDialog';
import { ChatView } from '../components/chat/ChatView';
import { Chat, Provider } from '../components/types';
import { useChatStateStore } from '../stores/chatStateStore';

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

  // Early return with error state if chat is null/undefined
  if (!chat) {
    console.error('🔄 [CHAT-PAGE] ERROR: No chat provided to ChatPage');
    return (
      <div className="flex flex-col items-center justify-center h-full p-4">
        <div className="text-center glass-light p-8 rounded-xl border border-primary-200/30">
          <h2 className="text-xl font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
            Chat Not Found
          </h2>
          <p className="text-neutral-600 dark:text-neutral-400 mb-4">
            The requested chat could not be loaded.
          </p>
          <button
            onClick={onBack}
            className="px-6 py-3 bg-gradient-to-r from-primary-500 to-cyan-500 hover:from-primary-600 hover:to-cyan-600 text-white rounded-lg transition-all duration-300 transform hover:scale-105 shadow-lg"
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
        ...message,
      })),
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
      <div className="flex items-center justify-between p-4 border-b border-primary-200/30 dark:border-primary-700/30 glass-light">
        <div className="flex items-center gap-4 flex-1 min-w-0">
          <h1 className="text-lg font-semibold bg-gradient-to-r from-primary-500 via-cyan-500 to-blue-500 bg-clip-text text-transparent truncate">
            {chat.title || 'Chat'}
          </h1>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={handleSettingsClick}
            className="flex items-center gap-2 px-3 py-2 glass-light border border-primary-200/30 hover:bg-primary-50/80 dark:hover:bg-primary-900/20 text-neutral-700 dark:text-neutral-300 rounded-lg transition-all duration-300 transform hover:scale-105"
            title="Chat settings"
          >
            <Settings size={16} />
            Settings
          </button>
          <button
            onClick={handleExport}
            className="flex items-center gap-2 px-3 py-2 bg-gradient-to-r from-primary-500 to-cyan-500 hover:from-primary-600 hover:to-cyan-600 text-white rounded-lg transition-all duration-300 transform hover:scale-105 shadow-lg"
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
