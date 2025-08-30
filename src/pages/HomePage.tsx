import React from 'react';
import { ChatArea } from '../components/ChatArea';
import { BrandIcon } from '../components/BrandIcon';
import { useModelStore } from '../stores/modelStore';

interface HomePageProps {
  onSendMessage: (message: string) => void;
  provider: 'openai' | 'anthropic' | 'ollama';
  onProviderChange: (provider: 'openai' | 'anthropic' | 'ollama') => void;
  onNavigateToAgents?: () => void;
}

export function HomePage({
  onSendMessage,
  provider,
  onProviderChange,
  onNavigateToAgents,
}: HomePageProps) {
  const { getCurrentModel } = useModelStore();
  const currentModel = getCurrentModel();

  return (
    <div className="flex flex-col items-center justify-center min-h-screen p-8">
      <div className="w-full max-w-4xl space-y-8">
        {/* Header */}
        <div className="flex items-center justify-center gap-3">
          <BrandIcon />
          <h1 className="text-[40px] md:text-[48px] font-light tracking-tight text-warm-900 dark:text-dark-bg-800">Good afternoon, Allen</h1>
        </div>
        

        {/* Chat Area */}
        <ChatArea
          messages={[]}
          onSendMessage={onSendMessage}
          provider={provider}
          onProviderChange={onProviderChange}
          position="top"
          onAgentToolsOverride={(tools) => {
            console.log('Agent tools overridden on home page:', tools);
            // TODO: Here we would update the current chat context with these tools
            // For now, we just log them
          }}
          onNavigateToAgents={onNavigateToAgents}
        />

        <div className="mt-10 text-xs text-warm-600 dark:text-dark-surface-600">
          Tip: Press <span className="inline-flex items-center gap-1 border border-warm-300 dark:border-dark-surface-400 rounded px-1.5 py-0.5">⌘K</span> for commands.
        </div>
      </div>
    </div>
  );
}