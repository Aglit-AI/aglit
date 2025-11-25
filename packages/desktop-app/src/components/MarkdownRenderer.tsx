import { memo, useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown, { Components } from 'react-markdown';

import 'highlight.js/styles/github-dark.css';
import 'katex/dist/katex.min.css';
import mermaid from 'mermaid';
import rehypeHighlight from 'rehype-highlight';
import rehypeKatex from 'rehype-katex';
import rehypeSlug from 'rehype-slug';
import remarkBreaks from 'remark-breaks';
import remarkEmoji from 'remark-emoji';
import remarkFootnotes from 'remark-footnotes';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';

import { Dialog } from './Dialog';
import { cn } from './layouts/typography';

export interface MarkdownRendererProps {
  content: string;
  className?: string;
  components?: Components;
  enableBreaks?: boolean;
}

const listClassName = 'list-disc pl-5 space-y-1';
const orderedListClassName = 'list-decimal pl-5 space-y-1';
const MARKDOWN_MIME_PATTERN = /markdown|commonmark|gfm|mkd|mkdown|mdown|text\/md/i;

// Initialize mermaid with dark theme
mermaid.initialize({
  startOnLoad: false,
  theme: 'dark',
  themeVariables: {
    primaryColor: '#0ea5e9',
    primaryTextColor: '#f8fafc',
    primaryBorderColor: '#1e293b',
    lineColor: '#64748b',
    secondaryColor: '#1e293b',
    tertiaryColor: '#334155',
    background: '#0f172a',
    mainBkg: '#1e293b',
    secondBkg: '#334155',
    labelBackground: '#1e293b',
    textColor: '#f8fafc',
    fontSize: '16px',
  },
});

// Mermaid component to render diagrams with interactive features
const MermaidDiagram = ({ chart }: { chart: string }) => {
  const ref = useRef<HTMLDivElement>(null);
  const idRef = useRef(`mermaid-${Math.random().toString(36).substr(2, 9)}`);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [svgContent, setSvgContent] = useState<string>('');

  useEffect(() => {
    const renderDiagram = async () => {
      try {
        const { svg } = await mermaid.render(idRef.current, chart);
        setSvgContent(svg);
        if (ref.current) {
          ref.current.innerHTML = svg;
        }
      } catch (error) {
        console.error('Error rendering mermaid diagram:', error);
        if (ref.current) {
          ref.current.innerHTML = `<pre class="text-red-400">Error rendering diagram: ${error}</pre>`;
        }
      }
    };

    renderDiagram();
  }, [chart]);

  const handleDownload = () => {
    const blob = new Blob([svgContent], { type: 'image/svg+xml' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `mermaid-diagram-${Date.now()}.svg`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const toggleFullscreen = () => {
    setIsFullscreen(!isFullscreen);
  };

  return (
    <>
      <div className="relative group my-4">
        <div
          ref={ref}
          className="mermaid-diagram cursor-pointer rounded-lg border border-slate-800/50 bg-slate-950/30 p-4 transition-all hover:border-slate-700 hover:bg-slate-950/50"
          onClick={toggleFullscreen}
        />
        <div className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 transition-opacity flex gap-2">
          <button
            onClick={e => {
              e.stopPropagation();
              handleDownload();
            }}
            className="px-3 py-1.5 text-xs bg-slate-800/90 hover:bg-slate-700 text-slate-100 rounded-md border border-slate-700 transition-colors flex items-center gap-1.5"
            title="Download SVG"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"
              />
            </svg>
            Download
          </button>
          <button
            onClick={e => {
              e.stopPropagation();
              toggleFullscreen();
            }}
            className="px-3 py-1.5 text-xs bg-slate-800/90 hover:bg-slate-700 text-slate-100 rounded-md border border-slate-700 transition-colors flex items-center gap-1.5"
            title="View Fullscreen"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M4 8V4m0 0h4M4 4l5 5m11-1V4m0 0h-4m4 0l-5 5M4 16v4m0 0h4m-4 0l5-5m11 5l-5-5m5 5v-4m0 4h-4"
              />
            </svg>
            Fullscreen
          </button>
        </div>
      </div>

      {/* Fullscreen Dialog */}
      <Dialog
        isOpen={isFullscreen}
        onClose={toggleFullscreen}
        maxWidth="7xl"
        variant="default"
        showCloseButton={false}
        className="h-[90vh]"
        contentClassName="p-0 overflow-hidden"
        zIndex={999999}
      >
        <div className="flex flex-col h-full">
          {/* Header with controls */}
          <div className="flex items-center justify-between p-4 border-b border-slate-700/50 bg-slate-900/50 flex-shrink-0">
            <h3 className="text-lg font-semibold text-slate-100">Diagram</h3>
            <div className="flex items-center gap-2">
              <button
                onClick={handleDownload}
                className="px-3 py-2 bg-slate-800 hover:bg-slate-700 text-slate-100 rounded-md border border-slate-600 transition-colors flex items-center gap-2"
                title="Download SVG"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"
                  />
                </svg>
                Download SVG
              </button>
              <button
                onClick={toggleFullscreen}
                className="p-2 bg-slate-800 hover:bg-slate-700 text-slate-100 rounded-md border border-slate-600 transition-colors"
                title="Close"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M6 18L18 6M6 6l12 12"
                  />
                </svg>
              </button>
            </div>
          </div>
          {/* Diagram content - scrollable area */}
          <div className="flex-1 overflow-auto min-h-0 p-8">
            {svgContent ? (
              <div
                className="mermaid-diagram-fullscreen w-full"
                dangerouslySetInnerHTML={{ __html: svgContent }}
              />
            ) : (
              <div className="text-slate-400">Loading diagram...</div>
            )}
          </div>
        </div>
      </Dialog>
    </>
  );
};

const extractNodeText = (node: any): string => {
  if (!node) return '';
  if (typeof node.value === 'string') {
    return node.value;
  }
  if (Array.isArray(node.children)) {
    const children = node.children as unknown[];
    return children.map(child => extractNodeText(child as any)).join('');
  }
  return '';
};

const baseComponents: Components = {
  p: ({ className, children, ...props }) => (
    <p className={cn('leading-relaxed', className)} {...props}>
      {children}
    </p>
  ),
  ul: ({ className, children, ...props }) => (
    <ul className={cn(listClassName, className)} {...props}>
      {children}
    </ul>
  ),
  ol: ({ className, children, ...props }) => (
    <ol className={cn(orderedListClassName, className)} {...props}>
      {children}
    </ol>
  ),
  li: ({ className, children, ...props }) => (
    <li className={cn('marker:text-current', className)} {...props}>
      {children}
    </li>
  ),
  pre: ({ className, children, ...props }) => (
    <pre
      className={cn(
        'overflow-x-auto rounded-xl border border-slate-800/80 bg-slate-950/80 text-slate-100 shadow p-4',
        className
      )}
      {...props}
    >
      {children}
    </pre>
  ),
  code: ({ node, inline, className, children, ...props }: any) => {
    const startLine = (node as any)?.position?.start?.line;
    const endLine = (node as any)?.position?.end?.line;
    const rawContent = extractNodeText(node);

    const hasValidPosition = typeof startLine === 'number' && typeof endLine === 'number';
    const inferredInline = hasValidPosition ? startLine === endLine : !rawContent.includes('\n');
    const isInline = (typeof inline === 'boolean' ? inline : undefined) ?? inferredInline;

    const normalizedBlockContent = rawContent.replace(/\n$/, '');
    const inlineContent = isInline ? rawContent : normalizedBlockContent;

    // Check if this is a mermaid code block
    const match = /language-(\w+)/.exec(className || '');
    const language = match ? match[1] : '';

    if (!isInline && language === 'mermaid') {
      return <MermaidDiagram chart={normalizedBlockContent} />;
    }

    if (isInline) {
      return (
        <code
          className={cn(
            'px-1.5 py-0.5 rounded border border-slate-800/80 bg-slate-950/70 font-mono text-[0.85em] text-slate-100',
            className
          )}
          {...props}
        >
          {inlineContent}
        </code>
      );
    }

    return (
      <code
        className={cn('font-mono text-sm leading-relaxed text-white', 'bg-transparent', className)}
        {...props}
      >
        {normalizedBlockContent}
      </code>
    );
  },
  a: ({ className, children, ...props }) => (
    <a
      className={cn(
        'text-sky-400 underline decoration-sky-400/50 underline-offset-2 transition-colors hover:text-sky-300 hover:decoration-sky-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70 rounded-sm px-0.5 py-0.5',
        className
      )}
      {...props}
    >
      {children}
    </a>
  ),
};

const MarkdownRendererInner = ({
  content,
  className,
  components,
  enableBreaks = false,
}: MarkdownRendererProps) => {
  const mergedComponents = useMemo<Components>(
    () => ({
      ...baseComponents,
      ...components,
    }),
    [components]
  );

  const remarkPlugins = useMemo(() => {
    const plugins: any[] = [
      remarkGfm,
      remarkMath,
      remarkEmoji,
      [remarkFootnotes, { inlineNotes: true }],
    ];
    if (enableBreaks) {
      plugins.push(remarkBreaks);
    }
    return plugins;
  }, [enableBreaks]);

  const rehypePlugins = useMemo((): any[] => {
    return [rehypeKatex, rehypeHighlight, rehypeSlug];
  }, []);

  return (
    <div className={cn('markdown-content', className)}>
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={rehypePlugins}
        components={mergedComponents}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
};

export const MarkdownRenderer = memo(
  MarkdownRendererInner,
  (prev, next) =>
    prev.content === next.content &&
    prev.className === next.className &&
    prev.enableBreaks === next.enableBreaks &&
    prev.components === next.components
);

MarkdownRenderer.displayName = 'MarkdownRenderer';

export default MarkdownRenderer;

export function hasMarkdownMimeType(payload: unknown): boolean {
  if (!payload) {
    return false;
  }

  const seen = new Set<any>();
  const queue: any[] = Array.isArray(payload) ? [...payload] : [payload];

  const isMarkdownString = (value: string | undefined | null): boolean => {
    if (!value) return false;
    if (MARKDOWN_MIME_PATTERN.test(value)) return true;
    const trimmed = value.trim();
    if (/\.m(d|arkdown)$/i.test(trimmed)) return true;
    if (/\.mdx$/i.test(trimmed)) return true;
    return false;
  };

  while (queue.length > 0) {
    const current = queue.shift();

    if (!current) {
      continue;
    }

    if (typeof current === 'string') {
      // Strings may carry filenames like readme.md
      if (isMarkdownString(current)) {
        return true;
      }
      continue;
    }

    if (typeof current !== 'object') {
      continue;
    }

    if (seen.has(current)) {
      continue;
    }
    seen.add(current);

    const candidates: Array<string | undefined> = [
      (current as any).mimeType,
      (current as any).mediaType,
      (current as any).contentType,
      (current as any).type,
      (current as any).format,
      (current as any)._contentType,
    ];

    for (const candidate of candidates) {
      if (isMarkdownString(candidate)) {
        return true;
      }
    }

    const possibleNames: Array<string | undefined> = [
      (current as any).fileName,
      (current as any).filename,
      (current as any).name,
    ];

    for (const name of possibleNames) {
      if (isMarkdownString(name)) {
        return true;
      }
    }

    const nestedKeys = [
      'result',
      'data',
      'content',
      'structuredContent',
      'parts',
      'items',
      'values',
      'outputs',
      'payload',
      'message',
      'messages',
      '_meta',
    ];

    for (const key of nestedKeys) {
      const value = (current as any)[key];
      if (!value) {
        continue;
      }

      if (Array.isArray(value)) {
        queue.push(...value);
      } else {
        queue.push(value);
      }
    }
  }

  return false;
}
