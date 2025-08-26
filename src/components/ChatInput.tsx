import React, { useState, useRef } from 'react';
import { Plus, SlidersHorizontal, Search, ArrowUp, Paperclip, Wrench } from 'lucide-react';
import { Provider } from './types';
import { ToolsDropdown } from './ToolsDropdown';
import { ModelDropdown } from './ModelDropdown';

interface ChatInputProps {
  onSendMessage: (_message: string) => void;
  provider: Provider;
  onProviderChange: (_provider: Provider) => void;
  selectedModel: string;
  onModelChange: (_model: string) => void;
  agent: string;
  onAgentChange: (_agent: string) => void;
  placeholder?: string;
  className?: string;
  position?: 'top' | 'bottom';
}

export function ChatInput({ 
  onSendMessage, 
  provider, 
  onProviderChange, 
  selectedModel,
  onModelChange,
  agent, 
  onAgentChange,
  placeholder = "How can I help you today?",
  className = "",
  position = "bottom"
}: ChatInputProps) {
  const [input, setInput] = useState("");
  const [showToolsDropdown, setShowToolsDropdown] = useState(false);
  const [attachedFiles, setAttachedFiles] = useState<File[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleSendMessage = () => {
    const content = input.trim();
    if (!content && attachedFiles.length === 0) return;
    
    // Here you would typically send both the message and files
    onSendMessage(content);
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

  return (
    <div className={`relative rounded-[28px] border border-[#2b2b2e] bg-[#141418]/90 shadow-xl p-4 ${className}`} style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
      {/* Attached Files */}
      {attachedFiles.length > 0 && (
        <div className="mb-3 space-y-2">
          {attachedFiles.map((file, index) => (
            <div key={index} className="flex items-center justify-between bg-[#1a1a1d] rounded-lg px-3 py-2">
              <div className="flex items-center space-x-2">
                <Paperclip size={14} className="text-zinc-400" />
                <span className="text-sm text-zinc-300 truncate">{file.name}</span>
                <span className="text-xs text-zinc-500">({(file.size / 1024).toFixed(1)} KB)</span>
              </div>
              <button
                onClick={() => removeFile(index)}
                className="text-zinc-500 hover:text-zinc-300 text-sm"
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}

      <input
        placeholder={"How can I help you today? " + placeholder}
        className="w-full h-16 rounded-2xl px-4 text-[15px] focus:outline-none placeholder:text-zinc-500 bg-transparent text-zinc-100"
        value={input}
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={handleKeyDown}
      />
      
      <div className="flex items-center justify-between mt-4 px-1">
        <div className="flex items-center gap-2">
          <button 
            onClick={() => fileInputRef.current?.click()}
            className="rounded-xl border border-[#2b2b2e] p-2 text-sm text-zinc-300 hover:bg-[#2a2a2d]" 
            title="Attach Files"
          >
            <Paperclip size={16} />
          </button>
          <div className="relative">
            <button 
              onClick={() => setShowToolsDropdown(!showToolsDropdown)}
              className="rounded-xl border border-[#2b2b2e] p-2 text-sm text-zinc-300 hover:bg-[#2a2a2d]" 
              title="Tools"
            >
              <Wrench size={16} />
            </button>
            <ToolsDropdown
              isOpen={showToolsDropdown}
              onClose={() => setShowToolsDropdown(false)}
              agent={agent}
              position={position}
            />
          </div>
          <ModelDropdown
            provider={provider}
            selectedModel={selectedModel}
            onModelChange={onModelChange}
            className="w-64"
            position={position}
          />
          <button className="inline-flex items-center gap-2 rounded-xl bg-[#b71c2b]/20 px-3 py-2 text-sm text-[#e0535f]" title="Research">
            <Search size={16} /> Research
          </button>
        </div>
        <button 
          onClick={handleSendMessage} 
          className="grid place-items-center rounded-full bg-[#9c1c2a] w-9 h-9 text-white shadow-sm" 
          title="Send"
        >
          <ArrowUp size={16} />
        </button>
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
    </div>
  );
}
