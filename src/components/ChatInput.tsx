import React, { useState, useRef, useEffect } from 'react';
import { Plus, SlidersHorizontal, ArrowUp, Paperclip, Wrench, Bot } from 'lucide-react';
import { Provider } from './types';
import { ToolsDropdown } from './ToolsDropdown';
import { useToolVisibilityStore } from '../stores/toolVisibilityStore';
import { useAgentStore } from '../stores/agentStore';
import { CreateAgentModal } from './CreateAgentModal';

interface ChatInputProps {
  onSendMessage: (_message: string) => void;
  provider: Provider;
  onProviderChange: (_provider: Provider) => void;
  placeholder?: string;
  className?: string;
  position?: 'top' | 'bottom';
  onSettingsClick?: () => void;
  onMakeAgentClick?: () => void;
}

export function ChatInput({ 
  onSendMessage, 
  provider, 
  onProviderChange,
  placeholder = "I can help you test your tool. I struggle a bit to plan multi step tasks but can assist with testing for your agent.",
  className = "",
  position = "bottom",
  onSettingsClick
}: ChatInputProps) {
  const [input, setInput] = useState("");
  const [showToolsDropdown, setShowToolsDropdown] = useState(false);
  const [attachedFiles, setAttachedFiles] = useState<File[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { hiddenCompanies, hiddenTools } = useToolVisibilityStore();
  const { createAgent, setAgentTools } = useAgentStore();
  const [showCreateAgent, setShowCreateAgent] = useState(false);
  const [creating, setCreating] = useState(false);

  const handleSendMessage = () => {
    const content = input.trim();
    if (!content && attachedFiles.length === 0) return;

    // Include attachment filenames inline so downstream parsing can pick them up
    const attachmentNote = attachedFiles.length > 0
      ? `\n\nAttachments: ${attachedFiles.map(f => f.name).join(', ')}`
      : '';
    const contentToSend = `${content}${attachmentNote}`.trim();

    onSendMessage(contentToSend);
    setInput("");
    setAttachedFiles([]);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSendMessage();
    }
  };

  const handleFileAttach = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    setAttachedFiles(prev => [...prev, ...files]);
  };

  const removeFile = (index: number) => {
    setAttachedFiles(prev => prev.filter((_, i) => i !== index));
  };

  const handleCreateAgent = () => setShowCreateAgent(true);

  // Blackout background and disable scroll when modal is open
  useEffect(() => {
    if (showCreateAgent) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => { document.body.style.overflow = ''; };
  }, [showCreateAgent]);

  return (
    <div className={`relative rounded-[28px] border border-black/10 dark:border-dark-surface-400 bg-white/80 dark:bg-dark-surface-200/90 backdrop-blur shadow-xl p-4 ${className}`} style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
      {/* Attached Files */}
      {attachedFiles.length > 0 && (
        <div className="mb-3 space-y-2">
          {attachedFiles.map((file, index) => (
            <div key={index} className="flex items-center justify-between bg-warm-200 rounded-lg px-3 py-2">
              <div className="flex items-center space-x-2">
                <Paperclip size={14} className="text-warm-600" />
                <span className="text-sm text-warm-800 truncate">{file.name}</span>
                <span className="text-xs text-warm-600">({(file.size / 1024).toFixed(1)} KB)</span>
              </div>
              <button
                onClick={() => removeFile(index)}
                className="text-warm-600 hover:text-warm-900 text-sm"
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}

      <input
        placeholder={placeholder}
        className="w-full h-16 rounded-2xl px-4 text-[15px] focus:outline-none placeholder:text-warm-600 dark:placeholder:text-dark-surface-500 bg-transparent text-warm-900 dark:text-dark-bg-800"
        value={input}
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={handleKeyDown}
      />
      
      <div className="flex items-center justify-between mt-4 px-1">
        <div className="flex items-center gap-2">
          <button 
            onClick={() => fileInputRef.current?.click()}
            className="rounded-xl border border-warm-300 p-2 text-sm text-warm-700 hover:bg-warm-200" 
            title="Attach Files"
          >
            <Paperclip size={16} />
          </button>
          <div className="relative">
            <button 
              onClick={() => setShowToolsDropdown(!showToolsDropdown)}
              className="rounded-xl border border-warm-300 p-2 text-sm text-warm-700 hover:bg-warm-200" 
              title="Tools"
            >
              <Wrench size={16} />
            </button>
            <ToolsDropdown
              isOpen={showToolsDropdown}
              onClose={() => setShowToolsDropdown(false)}
              position={position}
              onSettingsClick={onSettingsClick}
            />
          </div>
          {/* New Agent: shared modal trigger */}
          <button
            onClick={handleCreateAgent}
            className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md bg-gradient-to-r from-warm-100 to-cream-200 border border-warm-300 hover:bg-warm-200 transition-colors text-warm-900"
            title="Create a new agent with selected tools"
          >
            <Bot size={16} className="text-warm-700" />
            <span className="text-[13px] font-medium">New Agent</span>
          </button>
        </div>
        <div className="flex items-center gap-2">
          <button 
            onClick={handleSendMessage} 
            className="grid place-items-center rounded-full bg-accent-yellow hover:bg-accent-yellow/80 w-9 h-9 text-warm-900 shadow-lg hover:shadow-xl transition transform hover:-translate-y-0.5 border border-accent-yellow" 
            title="Send"
          >
            <ArrowUp size={16} />
          </button>
        </div>
    </div>

      {/* Hidden file input */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        onChange={handleFileAttach}
        className="hidden"
        accept="*/*"
      />

      <CreateAgentModal open={showCreateAgent} onClose={() => setShowCreateAgent(false)} />
    </div>
  );
}
