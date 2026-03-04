import ReactMarkdown, { Components } from 'react-markdown';

type MarkdownRendererProps = {
  content: string;
  className?: string;
  components?: Components;
};

const IMAGE_SIZE_TITLE_PREFIX = 'aglit-img-size:';

const readHtmlAttribute = (tag: string, attribute: string): string | null => {
  const regex = new RegExp(`${attribute}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const match = tag.match(regex);
  if (!match) {
    return null;
  }
  return (match[1] ?? match[2] ?? match[3] ?? '').trim();
};

const parseImageDimensionAttribute = (value: string | null): number | null => {
  if (!value) {
    return null;
  }
  const numeric = Number.parseInt(value.replace(/[^\d]/g, ''), 10);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return null;
  }
  return Math.min(4096, numeric);
};

const buildImageTitleMetadata = (
  titleRaw: string | null,
  width: number | null,
  height: number | null
): string | null => {
  const cleanTitle = (titleRaw ?? '').trim();
  if (!width && !height) {
    return cleanTitle.length > 0 ? cleanTitle : null;
  }

  const sizeTokens: string[] = [];
  if (width) {
    sizeTokens.push(`w=${width}`);
  }
  if (height) {
    sizeTokens.push(`h=${height}`);
  }

  const sizeMetadata = `${IMAGE_SIZE_TITLE_PREFIX}${sizeTokens.join(',')}`;
  return cleanTitle.length > 0 ? `${sizeMetadata}|${cleanTitle}` : sizeMetadata;
};

const parseImageTitleMetadata = (
  title: string | null | undefined
): { displayTitle: string | undefined; width: number | null; height: number | null } => {
  if (!title || !title.startsWith(IMAGE_SIZE_TITLE_PREFIX)) {
    return {
      displayTitle: title && title.length > 0 ? title : undefined,
      width: null,
      height: null,
    };
  }

  const payload = title.slice(IMAGE_SIZE_TITLE_PREFIX.length);
  const delimiterIndex = payload.indexOf('|');
  const sizePart = delimiterIndex >= 0 ? payload.slice(0, delimiterIndex) : payload;
  const remainder = delimiterIndex >= 0 ? payload.slice(delimiterIndex + 1).trim() : '';
  const segments = sizePart.split(',').map(segment => segment.trim());

  let width: number | null = null;
  let height: number | null = null;
  for (const segment of segments) {
    if (segment.startsWith('w=')) {
      width = parseImageDimensionAttribute(segment.slice(2));
      continue;
    }
    if (segment.startsWith('h=')) {
      height = parseImageDimensionAttribute(segment.slice(2));
    }
  }

  return {
    displayTitle: remainder.length > 0 ? remainder : undefined,
    width,
    height,
  };
};

const preprocessHtmlImageTags = (content: string): string => {
  return content.replace(/<img\b[^>]*>/gi, tag => {
    const src = readHtmlAttribute(tag, 'src');
    if (!src) {
      return tag;
    }

    const alt = (readHtmlAttribute(tag, 'alt') ?? '').replace(/\]/g, '\\]');
    const titleRaw = readHtmlAttribute(tag, 'title');
    const width = parseImageDimensionAttribute(readHtmlAttribute(tag, 'width'));
    const height = parseImageDimensionAttribute(readHtmlAttribute(tag, 'height'));
    const titleWithMetadata = buildImageTitleMetadata(titleRaw, width, height);
    const normalizedSrc = src.replace(/\s+/g, '%20').replace(/\)/g, '%29');

    if (titleWithMetadata && titleWithMetadata.length > 0) {
      const title = titleWithMetadata.replace(/"/g, '\\"');
      return `![${alt}](${normalizedSrc} "${title}")`;
    }
    return `![${alt}](${normalizedSrc})`;
  });
};

export function MarkdownRenderer({ content, className, components }: MarkdownRendererProps) {
  const processedContent = preprocessHtmlImageTags(content);
  const rootClassName = ['markdown-content', className].filter(Boolean).join(' ');

  return (
    <div className={rootClassName}>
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
          img: ({ src, alt, title }) => {
            const metadata = parseImageTitleMetadata(typeof title === 'string' ? title : undefined);
            return (
              <img
                src={src}
                alt={alt ?? ''}
                title={metadata.displayTitle}
                className="my-1 max-w-full rounded border border-slate-700/70"
                style={{
                  ...(metadata.width ? { width: `${metadata.width}px`, maxWidth: '100%' } : {}),
                  ...(metadata.height
                    ? {
                        height: `${metadata.height}px`,
                        maxHeight: `${Math.max(120, metadata.height)}px`,
                        objectFit: 'contain',
                      }
                    : {}),
                }}
                loading="lazy"
              />
            );
          },
          ...components,
        }}
      >
        {processedContent}
      </ReactMarkdown>
    </div>
  );
}
