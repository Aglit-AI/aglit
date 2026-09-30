import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';

import {
  type CSSProperties,
  type ReactNode,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import ReactMarkdown, { Components } from 'react-markdown';

import 'highlight.js/styles/github-dark.css';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import mermaid from 'mermaid';
import rehypeHighlight from 'rehype-highlight';
import rehypeSlug from 'rehype-slug';
import remarkBreaks from 'remark-breaks';
import remarkEmoji from 'remark-emoji';
import remarkFootnotes from 'remark-footnotes';
import remarkGfm from 'remark-gfm';

import { matchRemoteRoute } from '../config/remote-route-paths';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { isExternalLink, openExternalUrl } from '../utils/externalLinks';
import { Dialog } from './Dialog';
import {
  SessionResourceLink,
  type SessionResourceScope,
} from './chat/live-stream/SessionResourceLink';
import { FilePreviewSurface } from './chat/shared/FilePreviewSurface';
import { cn } from './layouts/typography';
import { ExpandableSecureImage, ExpandableSecureVideo } from './shared/ExpandableSecureMedia';
import { SecureAudio } from './shared/SecureMedia';

interface MarkdownRendererProps {
  content: string;
  className?: string;
  components?: Components;
  enableBreaks?: boolean;
  inlineMediaExclusions?: string[];
  sessionResourceScope?: SessionResourceScope;
}

const listClassName = 'list-disc pl-5 space-y-1';
const orderedListClassName = 'list-decimal pl-5 space-y-1';
const MARKDOWN_MIME_PATTERN = /markdown|commonmark|gfm|mkd|mkdown|mdown|text\/md/i;
const IMAGE_SIZE_TITLE_PREFIX = 'aglit-img-size:';
const SESSION_VIDEO_LINK_PATTERN = /\.(?:m4v|mov|mp4|ogv|webm)(?:[?#]|$)/i;
const SESSION_AUDIO_LINK_PATTERN = /\.(?:aac|flac|m4a|mp3|oga|ogg|wav)(?:[?#]|$)/i;

export const getSessionMediaIdentity = (href: string): string => {
  const trimmed = href.trim();
  const schemeTail = trimmed.replace(/^aglit-ai(?:-dev)?:\/\/session\//i, '');
  if (schemeTail !== trimmed) {
    return `/session-assets/${schemeTail.split(/[?#]/, 1)[0]}`;
  }
  try {
    const parsed = new URL(trimmed, 'https://session-asset.invalid');
    const markerIndex = parsed.pathname.indexOf('/session-assets/');
    return markerIndex >= 0 ? parsed.pathname.slice(markerIndex) : parsed.pathname;
  } catch {
    return trimmed.split(/[?#]/, 1)[0];
  }
};

export const getSessionMediaIdentitiesFromMarkdown = (content: string): Set<string> => {
  const identities = new Set<string>();
  const markdownTargetPattern = /\]\(\s*<?([^\s)>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g;
  for (const match of content.matchAll(markdownTargetPattern)) {
    const href = match[1]?.trim();
    if (href && getSessionMediaLinkKind(href)) {
      identities.add(getSessionMediaIdentity(href));
    }
  }
  return identities;
};

const getSessionMediaLinkKind = (href: string | undefined): 'video' | 'audio' | null => {
  if (
    !href ||
    (!href.startsWith('aglit-ai://session/') &&
      !href.startsWith('aglit-ai-dev://session/') &&
      !href.includes('/session-assets/'))
  ) {
    return null;
  }
  if (SESSION_VIDEO_LINK_PATTERN.test(href)) {
    return 'video';
  }
  if (SESSION_AUDIO_LINK_PATTERN.test(href)) {
    return 'audio';
  }
  return null;
};

const SessionMediaLink = ({
  href,
  kind,
  className,
  children,
}: {
  href: string;
  kind: 'video' | 'audio';
  className?: string;
  children: ReactNode;
}) => {
  const [resolvedHref, setResolvedHref] = useState<string | undefined>(undefined);
  if (kind === 'video') {
    return (
      <ExpandableSecureVideo
        src={href}
        linkLabel={children}
        dialogTitle="Video recording"
        className="max-h-72 w-full bg-black object-contain"
      />
    );
  }

  const label = (
    <a
      href={resolvedHref ?? href}
      className={cn(
        'text-sky-400 underline decoration-sky-400/50 underline-offset-2 transition-colors hover:text-sky-300 hover:decoration-sky-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70 rounded-sm px-0.5 py-0.5',
        className
      )}
      target="_blank"
      rel="noreferrer noopener"
      onClick={event => {
        // Avoid navigating the chat to an unsigned route during auth bootstrap. Once the secure
        // component resolves the URL, this link opens the same playable asset in a new tab.
        if (!resolvedHref) {
          event.preventDefault();
        }
      }}
    >
      {children}
    </a>
  );

  return (
    <span data-session-media-link={kind} className="my-2 block max-w-full">
      {label}
      <SecureAudio
        src={href}
        controls
        preload="metadata"
        onSignedUrlReady={setResolvedHref}
        className="mt-2 w-full"
      />
    </span>
  );
};

const isSessionAssetLink = (href: string | undefined): href is string => {
  if (!href) return false;
  return (
    href.startsWith('/session-assets/') ||
    href.startsWith('aglit-ai://session/') ||
    href.startsWith('aglit-ai-dev://session/') ||
    href.includes('/session-assets/')
  );
};

const getSessionAssetName = (href: string): string => {
  const path = href.split(/[?#]/, 1)[0];
  const encodedName = path.split('/').filter(Boolean).at(-1) || 'File';
  try {
    return decodeURIComponent(encodedName);
  } catch {
    return encodedName;
  }
};

const SessionAssetFileLink = ({
  href,
  className,
  children,
}: {
  href: string;
  className?: string;
  children: ReactNode;
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const sourceUrl = resolveSessionAssetSrc([href]) ?? href;
  const fileName = getSessionAssetName(href);

  return (
    <>
      <a
        href={href}
        data-prevent-assistant-dialog
        className={cn(
          'text-sky-400 underline decoration-sky-400/50 underline-offset-2 transition-colors hover:text-sky-300 hover:decoration-sky-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70 rounded-sm px-0.5 py-0.5',
          className
        )}
        onClick={event => {
          event.preventDefault();
          event.stopPropagation();
          setIsOpen(true);
        }}
      >
        {children}
      </a>
      <Dialog
        isOpen={isOpen}
        onClose={() => setIsOpen(false)}
        title={fileName}
        maxWidth="5xl"
        className="h-[min(88vh,56rem)]"
        contentClassName="p-3"
        fullScreenOnCompact
      >
        <FilePreviewSurface
          filePath={fileName}
          sourceUrl={sourceUrl}
          className="h-full"
          maxHeightClassName="max-h-[calc(88vh-8rem)]"
        />
      </Dialog>
    </>
  );
};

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

/**
 * Convert raw HTML img tags into markdown image syntax.
 * This keeps rendering safe while still supporting `<img ...>` in markdown tables.
 */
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

/**
 * Preprocess markdown content to convert bare session asset URIs to markdown image syntax.
 * Converts: aglit-ai://session/... or aglit-ai-dev://session/...
 * To: ![](aglit-ai://session/...)
 *
 * This allows the markdown parser to recognize them as images.
 */
const preprocessSessionAssetUris = (content: string): string => {
  const lines = content.split('\n');
  let insideFence = false;

  return lines
    .map(line => {
      if (/^\s*```/.test(line)) {
        insideFence = !insideFence;
        return line;
      }
      if (insideFence) {
        return line;
      }

      const trimmed = line.trim();
      if (!/^aglit-ai(?:-dev)?:\/\/session\/[^\s)>\]]+$/.test(trimmed)) {
        return line;
      }

      return line.replace(trimmed, `![](${trimmed})`);
    })
    .join('\n');
};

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
  const [zoom, setZoom] = useState(1);
  const [position, setPosition] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [dragStart, setDragStart] = useState({ x: 0, y: 0 });
  const containerRef = useRef<HTMLDivElement>(null);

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

  // Reset zoom and position when opening fullscreen
  useEffect(() => {
    if (isFullscreen) {
      setZoom(1);
      setPosition({ x: 0, y: 0 });
    }
  }, [isFullscreen]);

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

  const openFullscreen = () => {
    setIsFullscreen(true);
  };

  const closeFullscreen = () => {
    setIsFullscreen(false);
  };

  const handleZoomIn = () => {
    setZoom(prev => Math.min(prev + 0.25, 4));
  };

  const handleZoomOut = () => {
    setZoom(prev => Math.max(prev - 0.25, 0.25));
  };

  const handleResetZoom = () => {
    setZoom(1);
    setPosition({ x: 0, y: 0 });
  };

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const delta = e.deltaY > 0 ? -0.1 : 0.1;
    setZoom(prev => Math.max(0.25, Math.min(4, prev + delta)));
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    if (e.button === 0) {
      setIsDragging(true);
      setDragStart({ x: e.clientX - position.x, y: e.clientY - position.y });
    }
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (isDragging) {
      setPosition({
        x: e.clientX - dragStart.x,
        y: e.clientY - dragStart.y,
      });
    }
  };

  const handleMouseUp = () => {
    setIsDragging(false);
  };

  const handleMouseLeave = () => {
    setIsDragging(false);
  };

  return (
    <>
      <div className="relative group my-4">
        <div
          ref={ref}
          className="mermaid-diagram cursor-pointer rounded-lg border border-slate-800/50 bg-slate-950/30 p-4 transition-all hover:border-sky-600/50 hover:bg-slate-950/50"
          onClick={openFullscreen}
          title="Click to expand"
        />
        {/* Subtle expand indicator on hover */}
        <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none">
          <div className="bg-slate-900/80 backdrop-blur-sm rounded-lg px-3 py-2 flex items-center gap-2 text-slate-300 text-sm border border-slate-700/50">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M4 8V4m0 0h4M4 4l5 5m11-1V4m0 0h-4m4 0l-5 5M4 16v4m0 0h4m-4 0l5-5m11 5l-5-5m5 5v-4m0 4h-4"
              />
            </svg>
            Click to expand
          </div>
        </div>
      </div>

      {/* Fullscreen Dialog */}
      <Dialog
        isOpen={isFullscreen}
        onClose={closeFullscreen}
        maxWidth="7xl"
        variant="default"
        showCloseButton={true}
        className="h-[90vh]"
        contentClassName="p-0 overflow-hidden"
        zIndex={999999}
        headerContent={null}
      >
        <div className="flex flex-col h-full">
          {/* Header with controls */}
          <div className="flex items-center justify-between p-3 border-b border-slate-700/50 bg-slate-900/50 flex-shrink-0">
            <h3 className="text-lg font-semibold text-slate-100">Diagram</h3>
            <div className="flex items-center gap-2 mr-10">
              {/* Zoom controls */}
              <div className="flex items-center gap-1 bg-slate-800/50 rounded-md border border-slate-700 px-1">
                <button
                  onClick={handleZoomOut}
                  className="p-1.5 hover:bg-slate-700 text-slate-300 hover:text-slate-100 rounded transition-colors"
                  title="Zoom out"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M20 12H4"
                    />
                  </svg>
                </button>
                <button
                  onClick={handleResetZoom}
                  className="px-2 py-1 text-xs text-slate-300 hover:text-slate-100 hover:bg-slate-700 rounded transition-colors min-w-[3.5rem]"
                  title="Reset zoom"
                >
                  {Math.round(zoom * 100)}%
                </button>
                <button
                  onClick={handleZoomIn}
                  className="p-1.5 hover:bg-slate-700 text-slate-300 hover:text-slate-100 rounded transition-colors"
                  title="Zoom in"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M12 4v16m8-8H4"
                    />
                  </svg>
                </button>
              </div>
              <button
                onClick={handleDownload}
                className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-100 rounded-md border border-slate-600 transition-colors flex items-center gap-2 text-sm"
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
                Download
              </button>
            </div>
          </div>
          {/* Diagram content - zoomable and pannable area */}
          <div
            ref={containerRef}
            className={cn(
              'flex-1 overflow-hidden min-h-0 bg-slate-950/50',
              isDragging ? 'cursor-grabbing' : 'cursor-grab'
            )}
            onWheel={handleWheel}
            onMouseDown={handleMouseDown}
            onMouseMove={handleMouseMove}
            onMouseUp={handleMouseUp}
            onMouseLeave={handleMouseLeave}
          >
            {svgContent ? (
              <div
                className="mermaid-diagram-fullscreen w-full h-full flex items-center justify-center p-8"
                style={{
                  transform: `translate(${position.x}px, ${position.y}px) scale(${zoom})`,
                  transformOrigin: 'center center',
                  transition: isDragging ? 'none' : 'transform 0.1s ease-out',
                }}
                dangerouslySetInnerHTML={{ __html: svgContent }}
              />
            ) : (
              <div className="text-slate-400 flex items-center justify-center h-full">
                Loading diagram...
              </div>
            )}
          </div>
          {/* Footer hint */}
          <div className="px-4 py-2 border-t border-slate-700/50 bg-slate-900/30 text-xs text-slate-500 flex-shrink-0">
            Scroll to zoom • Drag to pan • Click zoom % to reset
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

/**
 * Convert session asset URIs to HTTP URLs that can be loaded by the browser.
 *
 * Format: {scheme}://session/sessions/{sessionId}/{path}
 * Output: /session-assets/sessions/{sessionId}/{path}
 *
 * Handles both aglit-ai:// and aglit-ai-dev:// schemes.
 */
const resolveImageSrc = (src: string | undefined): string | undefined => {
  if (!src || src.trim() === '') return undefined;

  // Normalize known canonical session-asset forms, including absolute host paths.
  const resolved = resolveSessionAssetSrc([src]);
  if (resolved) {
    return resolved;
  }
  return src;
};

const baseComponents: Components = {
  // Custom image component to handle session asset URLs
  img: ({ src, alt, title, className, style: rawStyle, ...props }) => {
    const resolvedSrc = resolveImageSrc(src);
    if (!resolvedSrc) {
      return null;
    }

    const metadata = parseImageTitleMetadata(typeof title === 'string' ? title : undefined);
    const style = (rawStyle as CSSProperties | undefined) ?? {};
    const sizedStyle: CSSProperties = {
      ...style,
      ...(metadata.width ? { width: `${metadata.width}px`, maxWidth: '100%' } : {}),
      ...(metadata.height
        ? {
            height: `${metadata.height}px`,
            maxHeight: `${Math.max(120, metadata.height)}px`,
            objectFit: 'contain',
          }
        : {}),
    };

    return (
      <ExpandableSecureImage
        src={resolvedSrc}
        alt={alt}
        dialogTitle={alt || metadata.displayTitle || 'Image'}
        title={metadata.displayTitle}
        className={cn('max-w-full h-auto rounded-lg my-2', className)}
        style={sizedStyle}
        loading="lazy"
        {...props}
      />
    );
  },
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
    <pre className={cn('overflow-x-auto rounded-xl text-slate-100 p-4', className)} {...props}>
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

    // Check if this is a mermaid code block
    const match = /language-(\w+)/.exec(className || '');
    const language = match ? match[1] : '';

    if (!isInline && language === 'mermaid') {
      return <MermaidDiagram chart={normalizedBlockContent} />;
    }

    // Block math: ```math ... ```
    if (!isInline && language === 'math') {
      try {
        const html = katex.renderToString(normalizedBlockContent, {
          displayMode: true,
          throwOnError: false,
        });
        return <div className="my-4 overflow-x-auto" dangerouslySetInnerHTML={{ __html: html }} />;
      } catch {
        return <pre className="text-red-400">Error rendering math: {normalizedBlockContent}</pre>;
      }
    }

    if (isInline) {
      // Inline math: `math:expression`
      if (rawContent.startsWith('math:')) {
        const mathExpr = rawContent.slice(5);
        try {
          const html = katex.renderToString(mathExpr, {
            displayMode: false,
            throwOnError: false,
          });
          return <span className="inline-math" dangerouslySetInnerHTML={{ __html: html }} />;
        } catch {
          return <code className="text-red-400">{rawContent}</code>;
        }
      }

      return (
        <code
          className={cn(
            'px-1 py-0.5 rounded border border-slate-800/80 bg-slate-950/70 font-mono text-[inherit] text-slate-100',
            className
          )}
          {...props}
        >
          {children}
        </code>
      );
    }

    // For block code, use children (processed by react-markdown) instead of raw extracted text
    return (
      <code
        className={cn('font-mono text-sm leading-relaxed text-white', 'bg-transparent', className)}
        {...props}
      >
        {children}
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
  table: ({ className, children, ...props }) => (
    <div className="my-4 overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-700/50">
      <table
        className={cn('w-full min-w-max border-collapse text-sm table-auto', className)}
        {...props}
      >
        {children}
      </table>
    </div>
  ),
  thead: ({ className, children, ...props }) => (
    <thead className={cn('bg-slate-800', className)} {...props}>
      {children}
    </thead>
  ),
  tbody: ({ className, children, ...props }) => (
    <tbody
      className={cn('divide-y divide-slate-200 dark:divide-slate-700/50', className)}
      {...props}
    >
      {children}
    </tbody>
  ),
  tr: ({ className, children, ...props }) => (
    <tr
      className={cn('transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/30', className)}
      {...props}
    >
      {children}
    </tr>
  ),
  th: ({ className, children, ...props }) => (
    <th
      className={cn(
        'px-4 py-2.5 text-left font-semibold !bg-slate-800 !text-slate-100 border-b border-slate-700/50 break-words',
        className
      )}
      {...props}
    >
      {children}
    </th>
  ),
  td: ({ className, children, ...props }) => (
    <td
      className={cn('px-4 py-2.5 !text-slate-700 dark:!text-slate-300 break-words', className)}
      {...props}
    >
      {children}
    </td>
  ),
};

const MarkdownRendererInner = ({
  content,
  className,
  components,
  enableBreaks = false,
  inlineMediaExclusions = [],
  sessionResourceScope,
}: MarkdownRendererProps) => {
  const openExternalLink = useCallback((href: string): boolean => {
    return openExternalUrl(href);
  }, []);

  // Preprocess content to normalize html img tags and bare session asset URIs into markdown images.
  const processedContent = useMemo(() => {
    return preprocessSessionAssetUris(preprocessHtmlImageTags(content));
  }, [content]);

  const excludedInlineMedia = useMemo(
    () => new Set(inlineMediaExclusions.map(getSessionMediaIdentity)),
    [inlineMediaExclusions]
  );

  const mergedComponents = useMemo<Components>(
    () => ({
      ...baseComponents,
      a: ({ className, children, href, onClick, target, rel, ...props }) => {
        if (href?.startsWith('/session-resources/')) {
          return (
            <SessionResourceLink href={href} scope={sessionResourceScope}>
              {children}
            </SessionResourceLink>
          );
        }
        const sessionMediaKind = getSessionMediaLinkKind(href);
        if (sessionMediaKind && href && !excludedInlineMedia.has(getSessionMediaIdentity(href))) {
          return (
            <SessionMediaLink href={href} kind={sessionMediaKind} className={className}>
              {children}
            </SessionMediaLink>
          );
        }
        if (isSessionAssetLink(href)) {
          return (
            <SessionAssetFileLink href={href} className={className}>
              {children}
            </SessionAssetFileLink>
          );
        }
        const isExternalHref = isExternalLink(href);
        return (
          <a
            href={href}
            className={cn(
              'text-sky-400 underline decoration-sky-400/50 underline-offset-2 transition-colors hover:text-sky-300 hover:decoration-sky-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70 rounded-sm px-0.5 py-0.5',
              className
            )}
            target={isExternalHref ? '_blank' : target}
            rel={isExternalHref ? 'noreferrer noopener' : rel}
            onClick={(event: any) => {
              if (typeof onClick === 'function') {
                onClick(event);
              }
              if (event.defaultPrevented || typeof href !== 'string') {
                return;
              }
              if (
                !event.metaKey &&
                !event.ctrlKey &&
                !event.shiftKey &&
                !event.altKey &&
                event.button === 0 &&
                !target &&
                typeof window !== 'undefined'
              ) {
                const url = new URL(href, window.location.href);
                const route =
                  url.origin === window.location.origin ? matchRemoteRoute(url.pathname) : null;
                const supportedQuery = [...url.searchParams.keys()].every(
                  key => key === 'workspaceId' || key === 'mode'
                );
                if (
                  route?.page === 'chat' &&
                  route.deviceId &&
                  route.sessionId &&
                  supportedQuery &&
                  !url.hash
                ) {
                  event.preventDefault();
                  useRemoteRouteStore.getState().pushRoute({
                    deviceId: route.deviceId,
                    workspaceId: route.workspaceId ?? url.searchParams.get('workspaceId'),
                    view: 'chat',
                    sessionId: route.sessionId,
                    mode: url.searchParams.get('mode') === 'voice' ? 'voice' : 'text',
                    agentId: null,
                    sessionInitAgentId: null,
                  });
                  window.requestAnimationFrame(() => {
                    document
                      .querySelector<HTMLElement>('.aglit-new-chat-drawer')
                      ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
                  });
                  return;
                }
              }
              if (openExternalLink(href)) {
                event.preventDefault();
              }
            }}
            {...props}
          >
            {children}
          </a>
        );
      },
      ...components,
    }),
    [components, excludedInlineMedia, openExternalLink, sessionResourceScope]
  );

  const remarkPlugins = useMemo(() => {
    const plugins: any[] = [remarkGfm, remarkEmoji, [remarkFootnotes, { inlineNotes: true }]];
    if (enableBreaks) {
      plugins.push(remarkBreaks);
    }
    return plugins;
  }, [enableBreaks]);

  const rehypePlugins = useMemo((): any[] => {
    return [rehypeHighlight, rehypeSlug];
  }, []);

  // Custom URL transform that allows aglit-ai:// and aglit-ai-dev:// schemes
  // ReactMarkdown v9+ strips unknown protocols by default
  const urlTransform = useCallback((url: string): string => {
    // Allow our custom session asset schemes
    if (url.startsWith('aglit-ai://') || url.startsWith('aglit-ai-dev://')) {
      return url;
    }
    // Allow standard web protocols
    if (
      url.startsWith('http://') ||
      url.startsWith('https://') ||
      url.startsWith('mailto:') ||
      url.startsWith('/') ||
      url.startsWith('#')
    ) {
      return url;
    }
    // Block other protocols for security
    return '';
  }, []);

  return (
    <div className={cn('markdown-content', className)}>
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={rehypePlugins}
        components={mergedComponents}
        urlTransform={urlTransform}
      >
        {processedContent}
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
