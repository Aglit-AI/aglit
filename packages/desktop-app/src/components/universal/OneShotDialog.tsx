import { Sparkles, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import ReactDOM from 'react-dom';
import api from '../../hooks/api';
import analyticsService from '@/analytics';
import { useToast } from '../../hooks/useToast';
import { useAgentStore } from '../../stores/agentStore';

interface OneShotDialogProps {
  isOpen: boolean;
  onClose: () => void;
  agentId: string;
  provider: 'claude' | 'codex';
}

export function OneShotDialog({ isOpen, onClose, agentId, provider }: OneShotDialogProps) {
  const [query, setQuery] = useState('');
  const [response, setResponse] = useState('');
  const [loading, setLoading] = useState(false);
  const responseContainerRef = useRef<HTMLDivElement | null>(null);

  // Toast notifications
  const { info } = useToast();

  // Get agent name
  const agents = useAgentStore(state => state.agents);
  const agent = agents.find(a => a.id === agentId);
  const agentName = agent?.name || agentId;

  const handleExecute = async () => {
    if (!query.trim()) return;

    try {
      setLoading(true);
      setResponse('');

      // Show toast notification
      info(`Starting one-shot with ${agentName}...`, 3000);

      // Track one-shot launch event
      analyticsService.trackEvent('agent_one_shot_launched', {
        agent_id: agentId,
        provider,
        source: 'one_shot_dialog',
        timestamp: Date.now()
      });

      console.log('🚀 [OneShotDialog] Starting one-shot execution for agent:', agentId);

      // Use EventSource for SSE streaming
      const url = `http://localhost:49117/agents/${agentId}/execute-one-shot`;

      // Use fetch with POST to initiate the stream
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          provider,
          query
        })
      });

      if (!response.ok || !response.body) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      // Read the stream
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();

        if (done) break;

        // Decode the chunk and add to buffer
        buffer += decoder.decode(value, { stream: true });

        // Process complete SSE messages
        const lines = buffer.split('\n');
        buffer = lines.pop() || ''; // Keep incomplete line in buffer

        for (const line of lines) {
          if (line.startsWith('data: ')) {
            try {
              const event = JSON.parse(line.slice(6));

              if (event.type === 'start') {
                // Show "Executing..." message when starting
                setResponse('Executing...\n\n');
              } else if (event.type === 'output') {
                // Append output chunk to response
                setResponse(prev => prev + event.data);
              } else if (event.type === 'error_output') {
                // Append error output
                setResponse(prev => prev + `[stderr] ${event.data}`);
              } else if (event.type === 'complete') {
                console.log('✅ [OneShotDialog] One-shot execution completed', event);
                if (!event.success) {
                  setResponse(prev => prev + `\n\n[Command failed with exit code ${event.exitCode}]`);
                }
              } else if (event.type === 'error') {
                setResponse(prev => prev + `\n\nError: ${event.error}`);
              }
            } catch (e) {
              console.warn('Failed to parse SSE event:', line, e);
            }
          }
        }
      }

      console.log('✅ [OneShotDialog] Stream completed');
    } catch (error) {
      console.error('❌ [OneShotDialog] Failed to execute one-shot:', error);
      setResponse(prev => prev + `\n\nError: ${error instanceof Error ? error.message : 'Unknown error occurred'}`);
    } finally {
      setLoading(false);
    }
  };

  const handleClose = useCallback(() => {
    setQuery('');
    setResponse('');
    onClose();
  }, [onClose]);

  useEffect(() => {
    if (!isOpen) return;

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        handleClose();
      }
    };

    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', handleEscape);

    return () => {
      document.body.style.overflow = '';
      document.removeEventListener('keydown', handleEscape);
    };
  }, [isOpen, handleClose]);

  useEffect(() => {
    if (!response) return;

    const container = responseContainerRef.current;
    if (!container) return;

    // Ensure the newest output is visible without manual scrolling
    requestAnimationFrame(() => {
      container.scrollTop = container.scrollHeight;
    });
  }, [response]);

  if (!isOpen) return null;

  const dialogContent = (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in-up"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          handleClose();
        }
      }}
    >
      <div
        className="relative w-full max-w-3xl bg-gradient-to-br from-slate-900 to-slate-950 border border-blue-400/30 rounded-2xl shadow-[0_0_80px_rgba(59,130,246,0.3)] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-8 py-6 bg-gradient-to-r from-slate-900/95 to-slate-950/95 backdrop-blur-xl border-b border-blue-400/20">
          <div className="flex items-center gap-3">
            <Sparkles className="h-6 w-6 text-cyan-300" />
            <h2 className="text-2xl font-bold bg-gradient-to-r from-blue-300 to-cyan-300 bg-clip-text text-transparent">
              One-shot: {agentName}
            </h2>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="p-2 rounded-full hover:bg-blue-500/20 transition-colors duration-300"
          >
            <X className="h-6 w-6 text-blue-300" />
          </button>
        </div>

        {/* Content */}
        <div className="px-8 py-6 space-y-6">
          <div className="space-y-4">
            <div>
              <label className="block text-sm font-semibold text-blue-200 mb-2">
                What do you want the agent to do?
              </label>
              <textarea
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="w-full h-32 px-4 py-3 bg-slate-800/50 border border-blue-400/30 rounded-lg text-blue-100 placeholder-blue-300/40 focus:outline-none focus:border-blue-400/60 focus:ring-2 focus:ring-blue-500/20 resize-none"
                placeholder="Example: Analyze the current page and tell me the top 3 headlines..."
                disabled={loading}
              />
            </div>

            {/* Response area */}
            {response && (
              <div
                ref={responseContainerRef}
                className="bg-slate-800/50 border border-blue-400/20 rounded-lg p-4 max-h-72 overflow-y-auto"
              >
                <p className="text-sm font-semibold text-blue-200 mb-2">Response:</p>
                <pre className="text-sm text-blue-100/80 whitespace-pre-wrap font-mono">{response}</pre>
              </div>
            )}

            {loading && (
              <div className="bg-blue-500/10 border border-blue-400/20 rounded-lg p-4 flex items-center gap-3">
                <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-cyan-300"></div>
                <p className="text-sm text-blue-100/80">Executing...</p>
              </div>
            )}
          </div>

          {/* Action Buttons */}
          <div className="flex items-center justify-end gap-3 pt-4 border-t border-blue-400/20">
            <button
              type="button"
              onClick={handleClose}
              className="px-6 py-3 rounded-lg border border-slate-600/60 text-slate-300 hover:bg-slate-800/50 transition-colors duration-300"
              disabled={loading}
            >
              Close
            </button>
            <button
              type="button"
              onClick={handleExecute}
              disabled={!query.trim() || loading}
              className="group relative inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 px-6 py-3 font-bold text-white shadow-[0_0_40px_rgba(59,130,246,0.4)] hover:shadow-[0_0_60px_rgba(59,130,246,0.8)] hover:scale-105 transition-all duration-300 border border-cyan-400/40 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Sparkles className="h-4 w-4 group-hover:rotate-[360deg] transition-all duration-500" />
              <span>Execute</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return ReactDOM.createPortal(dialogContent, document.body);
}
