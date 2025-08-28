import React from 'react';
import { ChatArea } from '../components/ChatArea';
import { IntegrationsSection } from '../components/IntegrationsSection';
import { BrandIcon } from '../components/BrandIcon';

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
  return (
    <div className="flex flex-col items-center justify-center min-h-screen p-8">
      <div className="w-full max-w-4xl space-y-8">
        {/* Header */}
        <div className="flex items-center gap-3">
          <BrandIcon />
          <h1 className="text-[38px] md:text-[46px] font-semibold tracking-tight text-warm-900 dark:text-dark-bg-800">Good afternoon, Allen! 👋</h1>
        </div>

        {/* Chat Area */}
        <ChatArea
          messages={[]}
          onSendMessage={onSendMessage}
          provider={provider}
          onProviderChange={onProviderChange}
          selectedModel={selectedModel}
          onModelChange={onModelChange}
          position="top"
        />

        {/* Integrations Section */}
        <IntegrationsSection />

        <div className="mt-10 text-xs text-warm-600 dark:text-dark-surface-600">
          Tip: Press <span className="inline-flex items-center gap-1 border border-warm-300 dark:border-dark-surface-400 rounded px-1.5 py-0.5">⌘K</span> for commands.
        </div>
      </div>
    </div>
  );
}
