import React, { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Plus, SlidersHorizontal, ArrowUp, Paperclip, Wrench, Bot } from 'lucide-react';
import { Provider } from './types';
import { ToolsDropdown } from './ToolsDropdown';
import { useToolVisibilityStore } from '../stores/toolVisibilityStore';
import { useAgentStore } from '../stores/agentStore';
import { mcpIntegrationService, MCPTool } from '../services/mcpIntegrationService';
import { getFriendlyName } from '../utils/toolsDisplay';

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
  placeholder = "How can I help you today?",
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
  const [agentName, setAgentName] = useState('New Agent');
  const [previewTools, setPreviewTools] = useState<MCPTool[]>([]);
  const [creating, setCreating] = useState(false);
  const [contextualizers, setContextualizers] = useState<Record<string, string>>({});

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

  const handleCreateAgent = async () => {
    try {
      const all = await mcpIntegrationService.getAllTools();
      const selectedList = all.filter(
        t => !hiddenCompanies.has(t.providerId) && !hiddenTools.has(t.name) && t.name !== 'setup'
      );
      setPreviewTools(selectedList);
      // Initialize contextualizer defaults from tool description
      const defaults: Record<string, string> = {};
      selectedList.forEach(t => { defaults[t.name] = t.description || ''; });
      setContextualizers(defaults);
      setAgentName('New Agent');
      setShowCreateAgent(true);
    } catch (err) {
      console.error('Prepare Create Agent failed:', err);
      alert('Failed to load tools for agent preview.');
    }
  };

  const performCreateAgent = async () => {
    if (creating) return;
    setCreating(true);
    try {
      const names = previewTools.map(t => t.name);
      const agent = createAgent(agentName.trim() || 'New Agent');
      setAgentTools(agent.id, names);
      try {
        await mcpIntegrationService.setAgentTools(agent.id, names);
      } catch (e) {
        console.warn('Failed to persist agent tools to server:', e);
      }
      setShowCreateAgent(false);
      alert(`Agent created!\nID: ${agent.id}\nTools: ${names.length}`);
    } catch (err) {
      console.error('Create Agent failed:', err);
      alert('Failed to create agent. See console for details.');
    } finally {
      setCreating(false);
    }
  };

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
          {/* Make an Agent: replaced dropdown CTA */}
          <button
            onClick={handleCreateAgent}
            className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md bg-gradient-to-r from-warm-100 to-cream-200 border border-warm-300 hover:bg-warm-200 transition-colors text-warm-900"
            title="Create a new agent with selected tools"
          >
            <Bot size={16} className="text-warm-700" />
            <span className="text-[13px] font-medium">Make an Agent</span>
          </button>
        </div>
        <div className="flex items-center gap-2">
          <button 
            onClick={handleSendMessage} 
            className="grid place-items-center rounded-full bg-gradient-to-r from-[#1A1A1A] to-[#333] w-9 h-9 text-white shadow-lg hover:shadow-xl transition transform hover:-translate-y-0.5" 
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

      {showCreateAgent && createPortal(
        <div className="fixed inset-0 z-50">
          {/* Blackout overlay across entire app */}
          <div className="fixed inset-0 bg-black/80" onClick={() => !creating && setShowCreateAgent(false)} />
          {/* Centered modal */}
          <div className="fixed inset-0 flex items-center justify-center p-4">
            <div className="w-full max-w-lg rounded-2xl border border-warm-300 bg-white shadow-2xl dark:bg-dark-surface-200 dark:border-dark-surface-400">
              <div className="px-5 py-4 border-b border-warm-200 dark:border-dark-surface-300 flex items-center justify-between">
                <div className="text-base font-semibold text-warm-900 dark:text-dark-bg-800">Create Agent</div>
              </div>
              <div className="p-5 space-y-4 max-h-[70vh] overflow-auto">
                <div>
                  <label className="block text-sm text-warm-700 dark:text-dark-surface-600 mb-1">Agent name</label>
                  <input
                    value={agentName}
                    onChange={(e)=>setAgentName(e.target.value)}
                    className="w-full px-3 py-2 border rounded-lg bg-white dark:bg-dark-surface-100 border-warm-300 dark:border-dark-surface-400 text-warm-900 dark:text-dark-bg-800 focus:outline-none focus:ring-2 focus:ring-accent-yellow"
                    placeholder="e.g., Sales Ops Assistant"
                  />
                </div>

                <div>
                  <div className="text-sm font-medium text-warm-800 dark:text-dark-bg-700 mb-2">Included tools</div>
                  {previewTools.length === 0 ? (
                    <div className="text-sm text-warm-600 dark:text-dark-surface-600">No tools selected.</div>
                  ) : (
                    <div className="space-y-2">
                      {previewTools.map(t => (
                        <div key={t.name} className="px-3 py-3 rounded-lg border border-warm-200 dark:border-dark-surface-300 bg-cream-50 dark:bg-dark-surface-100">
                          <div className="mb-2">
                            <div className="text-sm font-medium text-warm-900 dark:text-dark-bg-800">{getFriendlyName(t.name)}</div>
                            <div className="text-xs text-warm-600 dark:text-dark-surface-600">{t.description}</div>
                          </div>
                          <label className="block text-xs text-warm-700 dark:text-dark-surface-600 mb-1">Contextualizer</label>
                          <input
                            value={contextualizers[t.name] ?? ''}
                            onChange={(e)=>setContextualizers(prev => ({ ...prev, [t.name]: e.target.value }))}
                            placeholder="e.g., Send email messages via Gmail"
                            className="w-full px-2 py-1.5 border rounded bg-white dark:bg-dark-surface-100 border-warm-300 dark:border-dark-surface-400 text-sm"
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
              <div className="px-5 py-4 border-t border-warm-200 dark:border-dark-surface-300 flex items-center justify-end gap-2">
                <button
                  onClick={()=>setShowCreateAgent(false)}
                  disabled={creating}
                  className="px-3 py-1.5 rounded-lg text-sm border border-warm-300 dark:border-dark-surface-400 hover:bg-warm-200/60 dark:hover:bg-dark-surface-300/60"
                >
                  Cancel
                </button>
                <button
                  onClick={performCreateAgent}
                  disabled={creating || previewTools.length===0}
                  className="px-4 py-2 rounded-lg text-sm font-medium bg-yellow-200 hover:bg-yellow-100 text-warm-900 border border-yellow-300 shadow disabled:opacity-60"
                  title="Create Agent"
                >
                  {creating ? 'Creating…' : 'Create Agent'}
                </button>
              </div>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}
