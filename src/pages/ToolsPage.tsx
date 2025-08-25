import React, { useState, useEffect, useRef } from 'react';
import { Plus, Server, Monitor, X } from 'lucide-react';
import { BrandIcon } from '../components/BrandIcon';
import { IntegrationCard } from '../components/IntegrationCard';
import { GoogleSuiteLogo, DatadogLogo, LinearLogo } from '../components/IntegrationLogos';

interface ToolsPageProps {
  onNavigate?: (view: string) => void;
  className?: string;
}

export function ToolsPage({ onNavigate, className = "" }: ToolsPageProps) {
  const [showNewToolModal, setShowNewToolModal] = useState(false);
  const [newToolType, setNewToolType] = useState<'mcp' | 'browser' | null>(null);
  const modalRef = useRef<HTMLDivElement>(null);

  const companyTools = [
    { key: "gsuite", title: "Google Workspace", desc: "Calendar, Drive, Directory", Logo: GoogleSuiteLogo },
    { key: "datadog", title: "Datadog", desc: "Monitoring & Logs", Logo: DatadogLogo },
    { key: "linear", title: "Linear", desc: "Project Management", Logo: LinearLogo },
  ];

  const customTools = [
    { key: "custom1", title: "Custom Slack Bot", desc: "Internal notifications" },
    { key: "custom2", title: "JIRA Automation", desc: "Ticket management" },
  ];

  const handleNewTool = (type: 'mcp' | 'browser') => {
    setNewToolType(type);
    setShowNewToolModal(true);
  };

  const handleCloseModal = () => {
    setShowNewToolModal(false);
    setNewToolType(null);
  };

  // Handle clicking outside modal to close
  const handleBackdropClick = (e: React.MouseEvent) => {
    if (e.target === e.currentTarget) {
      handleCloseModal();
    }
  };

  // Handle Escape key to close modal
  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && showNewToolModal) {
        handleCloseModal();
      }
    };

    if (showNewToolModal) {
      document.addEventListener('keydown', handleEscape);
      // Prevent body scroll when modal is open
      document.body.style.overflow = 'hidden';
    }

    return () => {
      document.removeEventListener('keydown', handleEscape);
      document.body.style.overflow = 'unset';
    };
  }, [showNewToolModal]);

  return (
    <div className={`flex flex-col items-center justify-center min-h-screen p-8 ${className}`}>
      <div className="w-full max-w-4xl space-y-8">
        {/* Header */}
        <div className="flex items-center gap-3">
          <BrandIcon />
          <h1 className="text-[38px] md:text-[46px] font-semibold tracking-tight text-white">Tools</h1>
        </div>

        {/* Company Tools Section */}
        <section>
          <div className="mb-4">
            <h2 className="text-sm font-semibold text-[#b71c2b] tracking-wide uppercase">
              Your Company's Tools
            </h2>
          </div>
          
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-5">
            {companyTools.map((tool) => (
              <IntegrationCard
                key={tool.key}
                title={tool.title}
                desc={tool.desc}
                Logo={tool.Logo}
                onClick={() => console.log(`Clicked ${tool.title}`)}
                className="h-32" // Fixed height for consistent sizing
              />
            ))}
          </div>
        </section>

        {/* Custom Tools Section */}
        <section>
          <div className="mb-4">
            <h2 className="text-sm font-semibold text-[#b71c2b] tracking-wide uppercase mb-2">
              Your Custom Tools
            </h2>
            <p className="text-sm text-zinc-500">
              Tools you've created and configured for your specific workflows.
            </p>
          </div>
          
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-5">
            {customTools.map((tool) => (
              <IntegrationCard
                key={tool.key}
                title={tool.title}
                desc={tool.desc}
                Logo={GoogleSuiteLogo} // Placeholder logo
                onClick={() => console.log(`Clicked ${tool.title}`)}
                className="h-32" // Fixed height for consistent sizing
              />
            ))}
            
            {/* Create New Tool Button - Same size as other cards */}
            <button
              onClick={() => setShowNewToolModal(true)}
              className="h-32 text-left rounded-[22px] border-2 border-dashed border-[#2b2b2e] bg-[#141418]/90 shadow-lg px-5 py-6 hover:bg-[#1c1c1f] hover:border-[#9c1c2a] transition flex flex-col gap-2 items-center justify-center"
            >
              <div className="rounded-full bg-[#1a1a1d] p-3">
                <Plus size={24} className="text-zinc-400" />
              </div>
              <div className="text-center">
                <div className="text-[15px] font-semibold text-zinc-100">Create New Tool</div>
                <div className="text-sm text-zinc-400">Add custom functionality</div>
              </div>
            </button>
          </div>
        </section>
      </div>

      {/* New Tool Modal */}
      {showNewToolModal && (
        <div 
          className="fixed inset-0 bg-black/50 flex items-center justify-center z-50"
          onClick={handleBackdropClick}
        >
          <div 
            ref={modalRef}
            className="bg-[#1a1a1d] rounded-2xl p-6 max-w-md w-full mx-4 relative"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Close button */}
            <button
              onClick={handleCloseModal}
              className="absolute top-4 right-4 p-2 rounded-lg hover:bg-[#2a2a2d] transition-colors"
              aria-label="Close modal"
            >
              <X size={20} className="text-zinc-400" />
            </button>

            <h3 className="text-xl font-semibold text-white mb-4 pr-8">Create New Tool</h3>
            
            {!newToolType ? (
              <div className="space-y-3">
                <button
                  onClick={() => handleNewTool('mcp')}
                  className="w-full flex items-center gap-3 p-4 rounded-xl bg-[#2a2a2d] hover:bg-[#3a3a3d] transition-colors text-left"
                >
                  <Server size={20} className="text-[#9c1c2a]" />
                  <div>
                    <div className="font-medium text-white">Register MCP Server</div>
                    <div className="text-sm text-zinc-400">Connect to a Model Context Protocol server</div>
                  </div>
                </button>
                
                <button
                  onClick={() => handleNewTool('browser')}
                  className="w-full flex items-center gap-3 p-4 rounded-xl bg-[#2a2a2d] hover:bg-[#3a3a3d] transition-colors text-left"
                >
                  <Monitor size={20} className="text-[#9c1c2a]" />
                  <div>
                    <div className="font-medium text-white">Create from Browser Automation</div>
                    <div className="text-sm text-zinc-400">Automate web interactions with Chromium</div>
                  </div>
                </button>
              </div>
            ) : newToolType === 'mcp' ? (
              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-zinc-300 mb-2">MCP Server Configuration (JSON)</label>
                  <textarea
                    className="w-full h-32 p-3 rounded-lg bg-[#2a2a2d] border border-[#3a3a3d] text-white text-sm resize-none"
                    placeholder="Paste your MCP server configuration JSON here..."
                  />
                </div>
                <div className="flex gap-3">
                  <button
                    onClick={handleCloseModal}
                    className="flex-1 px-4 py-2 rounded-lg bg-[#2a2a2d] text-white hover:bg-[#3a3a3d] transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={() => {
                      console.log('Registering MCP server...');
                      handleCloseModal();
                    }}
                    className="flex-1 px-4 py-2 rounded-lg bg-[#9c1c2a] text-white hover:bg-[#b71c2a] transition-colors"
                  >
                    Register
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="text-center">
                  <Monitor size={48} className="text-[#9c1c2a] mx-auto mb-3" />
                  <p className="text-zinc-400">
                    Browser automation tool creation will open in a new tab with Chromium and chat interface.
                  </p>
                </div>
                <div className="flex gap-3">
                  <button
                    onClick={handleCloseModal}
                    className="flex-1 px-4 py-2 rounded-lg bg-[#2a2a2d] text-white hover:bg-[#3a3a3d] transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={() => {
                      console.log('Opening browser automation...');
                      // Here you would open the browser automation page
                      onNavigate?.('browser-automation');
                      handleCloseModal();
                    }}
                    className="flex-1 px-4 py-2 rounded-lg bg-[#9c1c2a] text-white hover:bg-[#b71c2a] transition-colors"
                  >
                    Open Browser Automation
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
