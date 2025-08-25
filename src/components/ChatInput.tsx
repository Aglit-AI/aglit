import React, { useState } from 'react';
import { Plus, SlidersHorizontal, Search, ArrowUp } from 'lucide-react';
import { Provider } from './types';

interface ChatInputProps {
  onSendMessage: (_message: string) => void;
  provider: Provider;
  onProviderChange: (_provider: Provider) => void;
  agent: string;
  onAgentChange: (_agent: string) => void;
  className?: string;
}

export function ChatInput({ 
  onSendMessage, 
  provider, 
  onProviderChange, 
  agent, 
  onAgentChange,
  className = "" 
}: ChatInputProps) {
  const [input, setInput] = useState("");

  const handleSendMessage = () => {
    const content = input.trim();
    if (!content) return;
    onSendMessage(content);
    setInput("");
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSendMessage();
    }
  };

  const agents = ["Executive Assistant", "Support Engineer", "Research Analyst"];

  return (
    <div className={`rounded-[28px] border border-[#2b2b2e] bg-[#141418]/90 shadow-xl p-4 ${className}`} style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
      <input
        placeholder="How can I help you today?"
        className="w-full h-16 rounded-2xl px-4 text-[15px] focus:outline-none placeholder:text-zinc-500 bg-transparent text-zinc-100"
        value={input}
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={handleKeyDown}
      />
      <div className="flex items-center justify-between mt-4 px-1">
        <div className="flex items-center gap-3 text-sm text-zinc-400">
          <span>Enterprise AI ▾</span>
          <select 
            value={agent} 
            onChange={(e) => onAgentChange(e.target.value)}
            className="rounded-lg border border-[#2b2b2e] px-2 py-1 bg-[#0b0b0c] text-zinc-100"
          >
            {agents.map(a => <option key={a} value={a}>{a}</option>)}
          </select>
          <select 
            value={provider} 
            onChange={(e) => onProviderChange(e.target.value as Provider)}
            className="rounded-lg border border-[#2b2b2e] px-2 py-1 bg-[#0b0b0c] text-zinc-100"
          >
            <option value="openai">OpenAI</option>
            <option value="anthropic">Anthropic</option>
          </select>
        </div>
        <div className="flex items-center gap-2">
          <button className="rounded-xl border border-[#2b2b2e] p-2 text-sm text-zinc-300 hover:bg-[#2a2a2d]" title="New">
            <Plus size={16} />
          </button>
          <button className="rounded-xl border border-[#2b2b2e] p-2 text-sm text-zinc-300 hover:bg-[#2a2a2d]" title="Settings">
            <SlidersHorizontal size={16} />
          </button>
          <button className="inline-flex items-center gap-2 rounded-xl bg-[#b71c2b]/20 px-3 py-2 text-sm text-[#e0535f]" title="Research">
            <Search size={16} /> Research
          </button>
          <button 
            onClick={handleSendMessage} 
            className="grid place-items-center rounded-full bg-[#9c1c2a] w-9 h-9 text-white shadow-sm" 
            title="Send"
          >
            <ArrowUp size={16} />
          </button>
        </div>
      </div>
    </div>
  );
}
