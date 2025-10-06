import { useMemo } from 'react';

import { AgentConfig } from '@aglit-ai/types';
import { Bot, FlaskConical, RefreshCcw, Sparkles, Wrench, X } from 'lucide-react';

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

interface LiveTestPanelProps {
  highlights: BuilderHighlight[];
  isLoading: boolean;
  onTestTool: (tool: MCPTool) => void;
  onTestAgent: (agent: AgentConfig, initialMessage?: string) => void;
  onClose?: () => void;
  fallbackExamplePhrases?: string[];
}

export function LiveTestPanel({
  highlights,
  isLoading,
  onTestTool,
  onTestAgent,
  onClose,
  fallbackExamplePhrases = [],
}: LiveTestPanelProps) {
  const agentHighlight = useMemo(() => highlights.find(item => item.kind === 'agent') as AgentHighlight | undefined, [highlights]);
  const toolHighlight = useMemo(() => highlights.find(item => item.kind === 'tool') as ToolHighlight | undefined, [highlights]);

  const agentExamplePhrases = useMemo(() => {
    const collected: string[] = [];
    const seen = new Set<string>();

    const appendPhrase = (value?: string | null) => {
      const normalized = (value || '').trim();
      if (!normalized || seen.has(normalized.toLowerCase())) {
        return;
      }
      seen.add(normalized.toLowerCase());
      collected.push(normalized);
    };

    if (agentHighlight?.agent?.examplePhrases) {
      agentHighlight.agent.examplePhrases.forEach(example => {
        if (!example) return;
        if (typeof example === 'string') {
          appendPhrase(example);
        } else if (typeof example.phrase === 'string') {
          appendPhrase(example.phrase);
        }
      });
    }

    fallbackExamplePhrases.forEach(appendPhrase);

    return collected.slice(0, 5);
  }, [agentHighlight, fallbackExamplePhrases]);

  const hasAgentSection = Boolean(agentHighlight);
  const hasToolSection = Boolean(toolHighlight);
  const showEmptyState = !hasAgentSection && !hasToolSection && !isLoading;

  return (
    <div className="flex h-full flex-col rounded-2xl border border-blue-500/30 bg-slate-900 p-5 shadow-[0_0_45px_rgba(59,130,246,0.18)]">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-blue-200">
            <Sparkles className="h-4 w-4 animate-pulse" />
            Live Test
          </div>
          <p className="mt-1 text-xs text-blue-200/70">
            Validate proposed agent or tool updates before approving them.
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
              aria-label="Close Live Test"
            >
              <X className="h-4 w-4 text-blue-200/70" />
            </button>
          )}
        </div>
      </div>

      <div className="mt-4 flex-1 space-y-4 overflow-y-auto pr-1">
        {isLoading && !hasAgentSection && !hasToolSection ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 rounded-xl border border-blue-400/20 bg-slate-800 py-10 text-blue-200">
            <RefreshCcw className="h-6 w-6 animate-spin" />
            <span className="text-sm font-medium">Syncing proposed updates…</span>
          </div>
        ) : showEmptyState ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 rounded-xl border border-blue-400/20 bg-slate-800 py-10 text-blue-200">
            <FlaskConical className="h-6 w-6" />
            <p className="text-sm text-center leading-relaxed">
              Approve a proposed change to populate quick tests for the updated agent or tool.
            </p>
          </div>
        ) : (
          <>
            {agentHighlight ? (
              <section className="rounded-xl border border-blue-400/30 bg-slate-800/70 p-4 shadow-sm">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex-1 min-w-[160px]">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-emerald-300">Agent Preview</p>
                    <h4 className="mt-1 text-lg font-semibold text-blue-50">
                      {agentHighlight.agent.name}
                    </h4>
                    <p className="mt-1 text-sm text-blue-200/80 leading-relaxed">
                      {agentHighlight.agent.shortDescription || agentHighlight.agent.description || 'Review how this agent behaves before shipping the changes.'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onTestAgent(agentHighlight.agent)}
                    className="inline-flex items-center gap-2 rounded-lg bg-gradient-to-r from-emerald-500/80 via-teal-500/80 to-blue-500/70 px-4 py-2 text-sm font-semibold text-white shadow-[0_0_25px_rgba(16,185,129,0.3)] transition-all duration-200 hover:shadow-[0_0_35px_rgba(16,185,129,0.5)]"
                  >
                    <Bot className="h-4 w-4" />
                    Open Test
                  </button>
                </div>

                {agentExamplePhrases.length > 0 ? (
                  <div className="mt-4">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-blue-200/80">Example Phrases</p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {agentExamplePhrases.map(phrase => (
                        <button
                          key={phrase}
                          type="button"
                          onClick={() => onTestAgent(agentHighlight.agent, phrase)}
                          className="group inline-flex items-center gap-1 rounded-full border border-blue-400/30 bg-slate-900/60 px-3 py-1 text-xs font-medium text-blue-100 hover:border-blue-300/60 hover:text-white transition-colors"
                        >
                          <Sparkles className="h-3 w-3 text-blue-300 transition-transform group-hover:rotate-180" />
                          “{phrase}”
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}
              </section>
            ) : null}

            {toolHighlight ? (
              <section className="rounded-xl border border-blue-400/30 bg-slate-800/70 p-4 shadow-sm">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex-1 min-w-[160px]">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-cyan-300">Tool Preview</p>
                    <h4 className="mt-1 text-lg font-semibold text-blue-50">
                      {toolHighlight.tool.displayName || toolHighlight.tool.name}
                    </h4>
                    <p className="mt-1 text-sm text-blue-200/80 leading-relaxed">
                      {toolHighlight.tool.description || 'Ensure the tool input and output look correct before approval.'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onTestTool(toolHighlight.tool)}
                    className="inline-flex items-center gap-2 rounded-lg bg-gradient-to-r from-cyan-500/80 via-sky-500/80 to-blue-500/80 px-4 py-2 text-sm font-semibold text-white shadow-[0_0_25px_rgba(59,130,246,0.35)] transition-all duration-200 hover:shadow-[0_0_35px_rgba(59,130,246,0.5)]"
                  >
                    <Wrench className="h-4 w-4" />
                    Test Tool
                  </button>
                </div>
              </section>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
