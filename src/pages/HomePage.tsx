import React from 'react';
import { ChatArea } from '../components/ChatArea';
import { IntegrationsSection } from '../components/IntegrationsSection';
import { BrandIcon } from '../components/BrandIcon';

interface HomePageProps {
  onSendMessage: (message: string) => void;
  provider: 'openai' | 'anthropic';
  onProviderChange: (provider: 'openai' | 'anthropic') => void;
  agent: string;
  onAgentChange: (agent: string) => void;
}

export function HomePage({
  onSendMessage,
  provider,
  onProviderChange,
  agent,
  onAgentChange
}: HomePageProps) {
  return (
    <div className="flex flex-col items-center justify-center min-h-screen p-8">
      <div className="w-full max-w-4xl space-y-8">
        {/* Header */}
        <div className="flex items-center gap-3">
          <BrandIcon />
          <h1 className="text-[38px] md:text-[46px] font-semibold tracking-tight text-white">Good afternoon, Allen! 👋</h1>
        </div>

        {/* Chat Area */}
        <ChatArea
          messages={[]}
          onSendMessage={onSendMessage}
          provider={provider}
          onProviderChange={onProviderChange}
          agent={agent}
          onAgentChange={onAgentChange}
        />

        {/* Integrations Section */}
        <IntegrationsSection />

        <div className="mt-10 text-xs text-zinc-500">
          Tip: Press <span className="inline-flex items-center gap-1 border border-[#2b2b2e] rounded px-1.5 py-0.5">⌘K</span> for commands.
        </div>
      </div>
    </div>
  );
}
