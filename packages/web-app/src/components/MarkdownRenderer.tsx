import ReactMarkdown, { Components } from 'react-markdown';

type MarkdownRendererProps = {
  content: string;
  className?: string;
  components?: Components;
};

export function MarkdownRenderer({ content, className, components }: MarkdownRendererProps) {
  return (
    <div className={className}>
      <ReactMarkdown
        components={{
          h1: ({ children }) => (
            <h1 className="mb-2 text-base font-semibold text-slate-100">{children}</h1>
          ),
          h2: ({ children }) => (
            <h2 className="mb-2 text-sm font-semibold text-slate-100">{children}</h2>
          ),
          h3: ({ children }) => (
            <h3 className="mb-1.5 text-sm font-semibold text-slate-200">{children}</h3>
          ),
          p: ({ children }) => <p className="mb-1.5 leading-relaxed text-slate-200">{children}</p>,
          ul: ({ children }) => (
            <ul className="mb-2 list-disc space-y-0.5 pl-4 text-slate-200">{children}</ul>
          ),
          ol: ({ children }) => (
            <ol className="mb-2 list-decimal space-y-0.5 pl-4 text-slate-200">{children}</ol>
          ),
          li: ({ children }) => <li>{children}</li>,
          blockquote: ({ children }) => (
            <blockquote className="mb-2 border-l-2 border-slate-600 pl-3 text-slate-300">
              {children}
            </blockquote>
          ),
          code: ({ children }) => (
            <code className="rounded bg-slate-900/80 px-1 py-0.5 text-[0.92em] text-sky-200">
              {children}
            </code>
          ),
          pre: ({ children }) => (
            <pre className="mb-2 overflow-auto rounded-md border border-slate-700/80 bg-slate-900/70 p-2 text-xs text-slate-200">
              {children}
            </pre>
          ),
          a: ({ href, children }) => (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="text-sky-300 underline underline-offset-2 hover:text-sky-200"
            >
              {children}
            </a>
          ),
          ...components,
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
