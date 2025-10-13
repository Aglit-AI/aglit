import { memo, useMemo } from 'react';
import ReactMarkdown, { Components } from 'react-markdown';

import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';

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
        'overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 text-slate-900 shadow-sm dark:border-slate-700 dark:bg-slate-900/90 dark:text-slate-100 p-3',
        className
      )}
      {...props}
    >
      {children}
    </pre>
  ),
  code: ({ node, inline, className, children, ...props }: any) => {
    const childArray = Array.isArray(children) ? children : [children];
    const rawContent = childArray.filter(Boolean).map(String).join('');
    const startLine = (node as any)?.position?.start?.line;
    const endLine = (node as any)?.position?.end?.line;

    const hasValidPosition = typeof startLine === 'number' && typeof endLine === 'number';
    const inferredInline = hasValidPosition ? startLine === endLine : !rawContent.includes('\n');
    const isInline = (typeof inline === 'boolean' ? inline : undefined) ?? inferredInline;

    const content = isInline ? rawContent : rawContent.replace(/\n$/, '');

    if (isInline) {
      return (
        <code
          className={cn(
            'px-1.5 py-0.5 rounded border border-slate-200 bg-slate-100 font-mono text-[0.85em] text-slate-900 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-100',
            className
          )}
          {...props}
        >
          {content}
        </code>
      );
    }

    return (
      <code
        className={cn(
          'block w-full font-mono text-sm leading-relaxed text-slate-800 dark:text-slate-100',
          'bg-transparent',
          className
        )}
        {...props}
      >
        {content}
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

  const remarkPlugins = enableBreaks ? [remarkGfm, remarkBreaks] : [remarkGfm];

  return (
    <div className={cn('markdown-content', className)}>
      <ReactMarkdown remarkPlugins={remarkPlugins} components={mergedComponents}>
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
