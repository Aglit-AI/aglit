import { AgentConfig } from '@aglit-ai/types';
import { Bot, FlaskConical, Play, RefreshCcw, Sparkles, X } from 'lucide-react';
import { MCPTool } from '../types/toolTypes';

export interface AgentHighlight {
  kind: 'agent';
  changeType: 'created' | 'updated';
  agent: AgentConfig;
  timestamp: number;
  sessionCreated?: boolean;
}

export interface ToolHighlight {
  kind: 'tool';
  changeType: 'created' | 'updated';
  tool: MCPTool & { updatedAt?: string | null; version?: number | null };
  timestamp: number;
  sessionCreated?: boolean;
}

export type BuilderHighlight = AgentHighlight | ToolHighlight;

interface BuilderHighlightsPanelProps {
  highlights: BuilderHighlight[];
  isLoading: boolean;
  onTestTool: (tool: MCPTool) => void;
  onTestAgent: (agent: AgentConfig) => void;
  onClose?: () => void;
}

export function BuilderHighlightsPanel({
  highlights,
  isLoading,
  onTestTool,
  onTestAgent,
  onClose,
}: BuilderHighlightsPanelProps) {
  const showEmptyState = highlights.length === 0 && !isLoading;
  return (
    <div className="flex h-full flex-col rounded-2xl border border-blue-500/30 bg-slate-900 p-5 shadow-[0_0_45px_rgba(59,130,246,0.18)]">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-blue-200">
            <Sparkles className="h-4 w-4 animate-pulse" />
            Live Test Bench
          </div>
          <p className="mt-1 text-xs text-blue-200/70">
            Recently created or updated items appear here for instant smoke testing.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {isLoading ? (
            <RefreshCcw className="h-4 w-4 animate-spin text-blue-200/70" />
          ) : null}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="rounded-full p-1 hover:bg-slate-800 transition-colors"
              aria-label="Close Live Test Bench"
            >
              <X className="h-4 w-4 text-blue-200/70" />
            </button>
          )}
        </div>
      </div>

      <div className="mt-4 flex-1 space-y-4 overflow-y-auto pr-1">
        {isLoading && highlights.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 rounded-xl border border-blue-400/20 bg-slate-800 py-10 text-blue-200">
            <RefreshCcw className="h-6 w-6 animate-spin" />
            <span className="text-sm font-medium">Syncing catalog…</span>
          </div>
        ) : showEmptyState ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 rounded-xl border border-blue-400/20 bg-slate-800 py-10 text-blue-200">
            <FlaskConical className="h-6 w-6" />
            <p className="text-sm text-center leading-relaxed">
              No new items yet. Start building and the builder will drop fresh tools and agents here to try.
            </p>
          </div>
        ) : (
          highlights.map(item => (
            <div
              key={`${item.kind}-${item.kind === 'tool' ? item.tool.id : item.agent.id}-${item.timestamp}`}
              className="group rounded-xl border border-blue-400/20 bg-slate-800 p-4 transition-all duration-300 hover:-translate-y-0.5 hover:border-blue-300/40 hover:bg-slate-750"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex-1">
                  <div className="flex items-center gap-2">
                    <p className="text-xs font-semibold uppercase tracking-wide text-blue-300">
                      {item.changeType === 'created' ? 'New' : 'Updated'} {item.kind === 'tool' ? 'Tool' : 'Agent'}
                    </p>
                    {item.sessionCreated && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 border border-emerald-400/30 px-2 py-0.5 text-[10px] font-semibold text-emerald-200">
                        <Sparkles className="h-2.5 w-2.5" />
                        Session
                      </span>
                    )}
                  </div>
                  <h4 className="mt-1 text-lg font-semibold text-blue-50">
                    {item.kind === 'tool' ? item.tool.displayName || item.tool.name : item.agent.name}
                  </h4>
                  <p className="mt-1 text-sm text-blue-200/80 line-clamp-3">
                    {item.kind === 'tool'
                      ? item.tool.description || 'Output-focused helper ready for action.'
                      : item.agent.shortDescription || item.agent.description || 'Agent available for a quick dry run.'}
                  </p>
                </div>
                <div className="flex-shrink-0 rounded-full border border-blue-400/20 bg-slate-700 px-3 py-1 text-xs font-semibold text-blue-200">
                  {item.changeType === 'created' ? 'Fresh' : 'Revamped'}
                </div>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-2">
                {item.kind === 'tool' ? (
                  <button
                    type="button"
                    onClick={() => onTestTool(item.tool)}
                    className="inline-flex items-center gap-2 rounded-lg border border-transparent bg-gradient-to-r from-cyan-500/80 via-sky-500/80 to-blue-500/80 px-4 py-2 text-sm font-semibold text-white shadow-[0_0_25px_rgba(59,130,246,0.25)] transition-all duration-200 hover:shadow-[0_0_35px_rgba(59,130,246,0.45)] focus:outline-none focus:ring-2 focus:ring-blue-400/40"
                  >
                    <Play className="h-4 w-4" />
                    Test Tool
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => onTestAgent(item.agent)}
                    className="inline-flex items-center gap-2 rounded-lg border border-transparent bg-gradient-to-r from-emerald-500/80 via-teal-500/80 to-blue-500/70 px-4 py-2 text-sm font-semibold text-white shadow-[0_0_25px_rgba(16,185,129,0.25)] transition-all duration-200 hover:shadow-[0_0_35px_rgba(16,185,129,0.45)] focus:outline-none focus:ring-2 focus:ring-emerald-400/40"
                  >
                    <Bot className="h-4 w-4" />
                    Quick Chat
                  </button>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
