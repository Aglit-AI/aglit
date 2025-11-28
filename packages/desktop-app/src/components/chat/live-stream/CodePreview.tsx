import { useMemo } from 'react';

import hljs from 'highlight.js/lib/common';
import 'highlight.js/styles/github-dark.css';

type CodePreviewTextSize = 'xxs' | 'xs' | 'sm' | 'base';

interface CodePreviewProps {
  value: string;
  language?: string | null;
  className?: string;
  scrollable?: boolean;
  header?: React.ReactNode;
  showLineNumbers?: boolean;
  textSize?: CodePreviewTextSize;
}

const formatLanguage = (language?: string | null): string | null => {
  if (!language) {
    return null;
  }
  const normalized = language.toLowerCase();
  if (normalized === 'plain' || normalized === 'text' || normalized === 'plaintext') {
    return null;
  }
  const map: Record<string, string> = {
    typescript: 'typescript',
    ts: 'typescript',
    tsx: 'tsx',
    javascript: 'javascript',
    js: 'javascript',
    jsx: 'jsx',
    json: 'json',
    markdown: 'markdown',
    md: 'markdown',
    yaml: 'yaml',
    yml: 'yaml',
    python: 'python',
    py: 'python',
    ruby: 'ruby',
    rb: 'ruby',
    go: 'go',
    rust: 'rust',
    rs: 'rust',
    java: 'java',
    swift: 'swift',
    csharp: 'csharp',
    cs: 'csharp',
    shell: 'bash',
    sh: 'bash',
    bash: 'bash',
    diff: 'diff',
    html: 'xml',
    css: 'css',
    scss: 'scss',
    sql: 'sql',
  };
  return map[normalized] ?? normalized;
};

export const CodePreview = ({
  value,
  language,
  className,
  scrollable = true,
  header,
  showLineNumbers = false,
  textSize = 'sm',
}: CodePreviewProps) => {
  const resolvedLanguage = formatLanguage(language);
  // Ensure value is a string to prevent hljs errors
  const safeValue = typeof value === 'string' ? value : '';
  const highlighted = useMemo(() => {
    if (!safeValue) {
      return '';
    }
    try {
      if (resolvedLanguage) {
        return hljs.highlight(safeValue, { language: resolvedLanguage }).value;
      }
      return hljs.highlightAuto(safeValue).value;
    } catch {
      return hljs.highlightAuto(safeValue).value;
    }
  }, [safeValue, resolvedLanguage]);

  const lineNumbers = useMemo(() => {
    if (!showLineNumbers || !safeValue) {
      return null;
    }
    return safeValue.split('\n').map((_, index) => (
      <span key={`ln-${index}`} className="block px-3 text-right text-xs text-slate-500">
        {index + 1}
      </span>
    ));
  }, [showLineNumbers, safeValue]);

  const textSizeClass = (() => {
    switch (textSize) {
      case 'xxs':
        return 'text-[10px]';
      case 'xs':
        return 'text-xs';
      case 'base':
        return 'text-base';
      case 'sm':
      default:
        return 'text-sm';
    }
  })();

  return (
    <div className={`flex h-full min-h-0 w-full flex-col overflow-hidden ${className ?? ''}`}>
      {header ? <div className="shrink-0 border-b border-slate-800/60">{header}</div> : null}
      <div className="flex min-h-0 flex-1 bg-slate-950/70">
        {lineNumbers ? (
          <div className="select-none border-r border-slate-800/60 bg-slate-950/90">
            {lineNumbers}
          </div>
        ) : null}
        <div className={`flex-1 min-h-0 ${scrollable ? 'overflow-auto' : ''}`}>
          <pre
            className={`hljs m-0 p-3 whitespace-pre-wrap break-words leading-relaxed font-mono text-slate-100 ${textSizeClass}`}
          >
            <code
              className={resolvedLanguage ? `language-${resolvedLanguage}` : undefined}
              dangerouslySetInnerHTML={{ __html: highlighted || '&nbsp;' }}
            />
          </pre>
        </div>
      </div>
    </div>
  );
};
