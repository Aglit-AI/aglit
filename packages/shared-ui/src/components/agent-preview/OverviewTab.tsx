/**
 * Overview tab component for displaying agent system prompt, examples, and configuration.
 * Ported verbatim from packages/web-app/src/pages/AgentPage.tsx
 */
import {
  Bot,
  FileText,
  Link,
  MessageSquare,
  Paperclip,
  Settings,
} from 'lucide-react';
import Markdown from 'react-markdown';
import { PROVIDER_NAMES } from '../../utils/tool-utils';
import { sanitizeDisplayText, sanitizeUrl } from '../../utils/sanitize';

export interface OverviewTabProps {
  /** System prompt text */
  systemPrompt?: string;
  /** Example phrases */
  examplePhrases?: Array<{ phrase: string }>;
  /** Chat provider ID */
  provider?: string;
  /** Chat model name */
  model?: string;
  /** Vision provider ID */
  visionProvider?: string;
  /** Vision model name */
  visionModel?: string;
  /** Categories for the agent */
  categories?: string[];
  /** Assets list */
  assets?: Array<{ type: string; label: string; id: string }>;
  /** Source URL (for imports) */
  sourceUrl?: string;
  /** Additional CSS class names */
  className?: string;
}

export function OverviewTab({
  systemPrompt,
  examplePhrases,
  provider,
  model,
  visionProvider,
  visionModel,
  categories,
  assets,
  sourceUrl,
  className = '',
}: OverviewTabProps) {
  // Sanitize user-controlled content for XSS prevention
  const safeSystemPrompt = sanitizeDisplayText(systemPrompt, 50000);
  const safeExamplePhrases = examplePhrases?.map(p => ({
    phrase: sanitizeDisplayText(p.phrase, 200),
  }));
  const safeModel = sanitizeDisplayText(model, 128);
  const safeVisionModel = sanitizeDisplayText(visionModel, 128);
  const safeCategories = categories?.map(c => sanitizeDisplayText(c, 64));
  const safeAssets = assets?.map(a => ({
    ...a,
    label: sanitizeDisplayText(a.label, 256),
    id: sanitizeDisplayText(a.id, 128),
  }));

  const providerName = provider ? PROVIDER_NAMES[provider] || sanitizeDisplayText(provider, 64) : null;
  const visionProviderName = visionProvider ? PROVIDER_NAMES[visionProvider] || sanitizeDisplayText(visionProvider, 64) : null;

  return (
    <div className={`grid grid-cols-1 lg:grid-cols-3 gap-4 ${className}`}>
      {/* Left Column - System Prompt (2/3) */}
      <div className="lg:col-span-2 order-2 lg:order-1">
        <section className="rounded-xl border border-slate-700/50 bg-slate-800/30 overflow-hidden h-full">
          <div className="px-4 py-3 border-b border-slate-700/50 flex items-center gap-2.5">
            <Bot className="h-4 w-4 text-cyan-400" />
            <h2 className="text-sm font-medium text-white">System Prompt</h2>
          </div>
          {safeSystemPrompt ? (
            <div className="p-4 text-xs text-slate-300 leading-relaxed markdown-content">
              <Markdown
                components={{
                  h1: ({ children }) => (
                    <h1 className="text-base font-bold text-white mt-3 mb-2">
                      {children}
                    </h1>
                  ),
                  h2: ({ children }) => (
                    <h2 className="text-sm font-bold text-white mt-3 mb-1">{children}</h2>
                  ),
                  h3: ({ children }) => (
                    <h3 className="text-xs font-semibold text-white mt-2 mb-1">
                      {children}
                    </h3>
                  ),
                  p: ({ children }) => <p className="mb-2">{children}</p>,
                  strong: ({ children }) => (
                    <strong className="font-semibold text-white">{children}</strong>
                  ),
                  em: ({ children }) => <em className="italic">{children}</em>,
                  code: ({ children }) => (
                    <code className="bg-slate-900/70 px-1.5 py-0.5 rounded text-cyan-300 text-[11px]">
                      {children}
                    </code>
                  ),
                  pre: ({ children }) => (
                    <pre className="bg-slate-900/70 p-3 rounded-lg overflow-x-auto my-2">
                      {children}
                    </pre>
                  ),
                  ul: ({ children }) => (
                    <ul className="list-disc pl-4 my-2">{children}</ul>
                  ),
                  ol: ({ children }) => (
                    <ol className="list-decimal pl-4 my-2">{children}</ol>
                  ),
                  li: ({ children }) => <li className="mb-1">{children}</li>,
                  // Sanitize href to prevent javascript: URLs
                  a: ({ href, children }) => (
                    <a
                      href={sanitizeUrl(href)}
                      className="text-cyan-400 hover:text-cyan-300 underline"
                      rel="noopener noreferrer"
                      target="_blank"
                    >
                      {children}
                    </a>
                  ),
                  blockquote: ({ children }) => (
                    <blockquote className="border-l-2 border-slate-600 pl-3 italic my-2 text-slate-400">
                      {children}
                    </blockquote>
                  ),
                }}
              >
                {safeSystemPrompt}
              </Markdown>
            </div>
          ) : (
            <div className="p-4 text-center py-12">
              <Bot className="h-8 w-8 text-slate-600 mx-auto mb-3" />
              <p className="text-sm text-slate-500">No system prompt configured</p>
            </div>
          )}
        </section>
      </div>

      {/* Right Column - Example Phrases, Categories, Config, Assets (1/3) */}
      <div className="lg:col-span-1 order-1 lg:order-2 flex flex-col gap-3">
        {/* Source URL (for imports) */}
        {sourceUrl && (
          <section className="rounded-xl border border-slate-700/50 bg-slate-800/30 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-700/50 flex items-center gap-2.5">
              <Link className="h-4 w-4 text-sky-400" />
              <h2 className="text-sm font-medium text-white">Source</h2>
            </div>
            <div className="p-3">
              <p className="text-xs text-slate-300 break-all">{sourceUrl}</p>
            </div>
          </section>
        )}

        {/* Categories */}
        {safeCategories && safeCategories.length > 0 && (
          <section className="rounded-xl border border-slate-700/50 bg-slate-800/30 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-700/50 flex items-center gap-2.5">
              <svg className="h-4 w-4 text-purple-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z" />
              </svg>
              <h2 className="text-sm font-medium text-white">Categories</h2>
            </div>
            <div className="p-3 flex flex-wrap gap-2">
              {safeCategories.map((category, idx) => (
                <span
                  key={idx}
                  className="px-2.5 py-1 rounded-full bg-purple-500/10 border border-purple-400/20 text-purple-300 text-xs font-medium"
                >
                  {category}
                </span>
              ))}
            </div>
          </section>
        )}

        {/* Example Phrases - Always show with empty state */}
        {(() => {
          // Assets section is always shown, so we always have other sections
          const hasExamples = safeExamplePhrases && safeExamplePhrases.length > 0;
          return (
            <section
              className="rounded-xl border border-slate-700/50 bg-slate-800/30 overflow-hidden"
            >
              <div className="px-4 py-3 border-b border-slate-700/50 flex items-center gap-2.5">
                <MessageSquare className="h-4 w-4 text-blue-400" />
                <h2 className="text-sm font-medium text-white">Examples</h2>
                {hasExamples && (
                  <span className="text-xs text-slate-500 ml-auto">
                    {safeExamplePhrases.length}
                  </span>
                )}
              </div>
              <div className="p-3">
                {hasExamples ? (
                  <div className="space-y-2">
                    {safeExamplePhrases.map((phrase, idx) => (
                      <div
                        key={idx}
                        className="text-xs text-blue-100/80 px-3 py-2 rounded-lg bg-slate-900/50 border border-slate-700/30 overflow-hidden"
                      >
                        <span className="line-clamp-2">{phrase.phrase}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-center py-4">
                    <MessageSquare className="h-6 w-6 text-slate-600 mx-auto mb-2" />
                    <p className="text-xs text-slate-500">No example phrases configured</p>
                  </div>
                )}
              </div>
            </section>
          );
        })()}

        {/* Configuration Info */}
        {(providerName || safeModel || visionProviderName || safeVisionModel) && (
          <section className="rounded-xl border border-slate-700/50 bg-slate-800/30 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-700/50 flex items-center gap-2.5">
              <Settings className="h-4 w-4 text-slate-400" />
              <h2 className="text-sm font-medium text-white">Configuration</h2>
            </div>
            <div className="p-3 space-y-3">
              {/* Chat Model */}
              {(providerName || safeModel) && (
                <div className="space-y-1.5">
                  <div className="text-[10px] uppercase tracking-wider text-slate-500 font-medium">Chat</div>
                  <div className="space-y-1">
                    {providerName && (
                      <div className="flex items-center justify-between">
                        <span className="text-xs text-slate-400">Provider</span>
                        <span className="text-xs text-white font-medium">{providerName}</span>
                      </div>
                    )}
                    {safeModel && (
                      <div className="flex items-center justify-between">
                        <span className="text-xs text-slate-400">Model</span>
                        <span className="text-xs text-white font-mono truncate ml-2">
                          {safeModel}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              )}
              {/* Vision Model */}
              {(visionProviderName || safeVisionModel) && (
                <div className="space-y-1.5">
                  <div className="text-[10px] uppercase tracking-wider text-slate-500 font-medium">Vision</div>
                  <div className="space-y-1">
                    {visionProviderName && (
                      <div className="flex items-center justify-between">
                        <span className="text-xs text-slate-400">Provider</span>
                        <span className="text-xs text-white font-medium">{visionProviderName}</span>
                      </div>
                    )}
                    {safeVisionModel && (
                      <div className="flex items-center justify-between">
                        <span className="text-xs text-slate-400">Model</span>
                        <span className="text-xs text-white font-mono truncate ml-2">
                          {safeVisionModel}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </section>
        )}

        {/* Assets - Always show with empty state */}
        <section className="rounded-xl border border-slate-700/50 bg-slate-800/30 overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-700/50 flex items-center gap-2.5">
            <Paperclip className="h-4 w-4 text-slate-400" />
            <h2 className="text-sm font-medium text-white">Assets</h2>
            {safeAssets && safeAssets.length > 0 && (
              <span className="text-xs text-slate-500 ml-auto">
                {safeAssets.length}
              </span>
            )}
          </div>
          <div className="p-2">
            {safeAssets && safeAssets.length > 0 ? (
              <div className="space-y-1">
                {safeAssets.map(asset => (
                  <div
                    key={asset.id}
                    className="flex items-center gap-2.5 px-3 py-2 rounded-lg bg-slate-900/50 text-xs"
                  >
                    {asset.type === 'url' ? (
                      <Link className="h-3.5 w-3.5 text-blue-400 flex-shrink-0" />
                    ) : (
                      <FileText className="h-3.5 w-3.5 text-slate-400 flex-shrink-0" />
                    )}
                    <span className="text-white truncate">{asset.label}</span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-center py-4">
                <Paperclip className="h-6 w-6 text-slate-600 mx-auto mb-2" />
                <p className="text-xs text-slate-500">No assets included</p>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

export default OverviewTab;
