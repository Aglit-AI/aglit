import React from 'react';
import { ChatMessage } from './ChatMessage';
import { ChatInput } from './ChatInput';
import { Message, Provider } from './types';

interface ChatAreaProps {
  messages: Message[];
  onSendMessage: (_message: string) => void;
  provider: Provider;
  onProviderChange: (_provider: Provider) => void;
  selectedModel: string;
  onModelChange: (_model: string) => void;
  agent: string;
  onAgentChange: (_agent: string) => void;
  className?: string;
  position?: 'top' | 'bottom';
}

export function ChatArea({ 
  messages, 
  onSendMessage, 
  provider, 
  onProviderChange, 
  selectedModel,
  onModelChange,
  agent, 
  onAgentChange,
  className = "",
  position = "bottom"
}: ChatAreaProps) {
  const agents = [
    "Executive Assistant", 
    "Support Engineer", 
    "Data Analyst"
  ];

  const agentExamples = {
    "Executive Assistant": "e.g., 'reschedule my 1 on 1s on Friday to earlier this week'",
    "Support Engineer": "e.g., 'Find all the datadog logs for customer allen@aglit.ai'",
    "Data Analyst": "e.g., 'Plot visuals for last week's MRR for GenAI.'"
  };

  return (
    <div className={className}>
      {/* Agent Tabs */}
      <div className="flex items-center border-b border-[#2b2b2e]">
        {agents.map((agentOption) => (
          <button
            key={agentOption}
            onClick={() => onAgentChange(agentOption)}
            className={`px-4 py-2 text-sm font-medium transition-colors relative ${
              agent === agentOption
                ? 'text-[#9c1c2a] border-b-2 border-[#9c1c2a]'
                : 'text-zinc-400 hover:text-zinc-300'
            }`}
          >
            {agentOption}
          </button>
        ))}
      </div>

      {/* Chat transcript */}
      <div className="mt-62space-y-2 max-h-[40vh] overflow-auto pr-2">
        {messages.map((message, i) => (
          <ChatMessage key={i} message={message} />
        ))}
      </div>

      {/* Chat Input */}
      <ChatInput
        onSendMessage={onSendMessage}
        provider={provider}
        onProviderChange={onProviderChange}
        selectedModel={selectedModel}
        onModelChange={onModelChange}
        agent={agent}
        onAgentChange={onAgentChange}
        placeholder={agentExamples[agent as keyof typeof agentExamples]}
        className="mt-6"
        position={position}
      />
    </div>
  );
}
