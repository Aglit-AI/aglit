import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';

import {
  Children,
  type ComponentProps,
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

import './chat/live-stream/CodePreview.css';
import './chat/tool-previews/markdown-appearance.css';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import rehypeHighlight from 'rehype-highlight';
import rehypeSlug from 'rehype-slug';
import remarkBreaks from 'remark-breaks';
import remarkEmoji from 'remark-emoji';
import remarkFootnotes from 'remark-footnotes';
import remarkGfm from 'remark-gfm';

import appearancePalette from '../../../types/src/appearance-palette.json';
import { useThemeStore } from '../stores/themeStore';

import { getPublicAppOrigin } from '../config/service-endpoints';
import { isHostedConsoleAlias } from '../config/publicAccountOrigin';
import { navigateWithinApp } from '../utils/appNavigation';
import { isExternalLink, openExternalUrl } from '../utils/externalLinks';
import { Dialog } from './Dialog';
import {
  SessionResourceLink,
  type SessionResourceScope,
} from './chat/live-stream/SessionResourceLink';
import { FilePreviewSurface } from './chat/shared/FilePreviewSurface';
import { navigateEmployeeChatLink } from './employeeChatLinkNavigation';
import { LocalFileLink, parseLocalFileLink } from './LocalFileLink';
import { cn } from './layouts/typography';
import {
  getSessionMediaIdentity,
  getSessionMediaLinkKind,
  isSessionImageLink,
  normalizeMarkdownSessionUri,
} from './markdownMediaIdentity';
import { HorizontalScrollbar } from './shared/HorizontalScrollbar';
import { ExpandableSecureImage, ExpandableSecureVideo } from './shared/ExpandableSecureMedia';
import { isAnySessionAssetUri, SecureAudio } from './shared/SecureMedia';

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
const IMAGE_SIZE_TITLE_PREFIX = 'aglit-img-size:';
export {
  getSessionMediaIdentitiesFromMarkdown,
  getSessionMediaIdentity,
} from './markdownMediaIdentity';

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
      href={resolvedHref ?? '#asset'}
      className={cn(
        'markdown-link underline underline-offset-2 transition-colors rounded-sm px-0.5 py-0.5',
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

const isSessionAssetLink = (href: string | undefined): boolean => {
  if (!href) return false;
  return (
    href.startsWith('/session-assets/') ||
    isAnySessionAssetUri(href) ||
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

export const SessionAssetFileLink = ({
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
        href="#asset"
        data-prevent-assistant-dialog
        className={cn(
          'markdown-link underline underline-offset-2 transition-colors rounded-sm px-0.5 py-0.5',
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
 * Converts: aglit-ai://session/... (or any environment's scheme, e.g. aglit-ai-staging://session/...)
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
      if (!/^aglit-ai(?:-[a-z]+)?:\/\/session\/[^\s)>\]]+$/.test(trimmed)) {
        return line;
      }

      return line.replace(trimmed, `![](${trimmed})`);
    })
    .join('\n');
};

let mermaidLoading: Promise<typeof import('mermaid')['default']> | undefined;
const loadMermaid = () => mermaidLoading ??= import('mermaid').then(({ default: mermaid }) => mermaid);
// Mermaid configuration is global: serialize renders so theme changes cannot mix palettes.
let mermaidRenderQueue: Promise<void> = Promise.resolve();

// Mermaid component to render diagrams with interactive features
const MermaidDiagram = ({ chart }: { chart: string }) => {
  const theme = useThemeStore(state => state.theme);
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
    let cancelled = false;
    const renderDiagram = async () => {
      if (cancelled) return;
      try {
        const mermaid = await loadMermaid();
        const colors = appearancePalette[theme];
        mermaid.initialize({
          startOnLoad: false,
          theme: 'base',
          themeVariables: {
            primaryColor: colors.raised,
            primaryTextColor: colors.text,
            primaryBorderColor: colors.border,
            lineColor: colors.secondary,
            secondaryColor: colors.surface,
            tertiaryColor: colors.raised,
            background: colors.surface,
            mainBkg: colors.raised,
            secondBkg: colors.surface,
            labelBackground: colors.surface,
            textColor: colors.text,
            fontSize: '16px',
          },
        });
        const { svg } = await mermaid.render(idRef.current, chart);
        if (cancelled) return;
        setSvgContent(svg);
        if (ref.current) ref.current.innerHTML = svg;
      } catch (error) {
        if (cancelled) return;
        console.error('Error rendering mermaid diagram:', error);
        if (ref.current) {
          const message = document.createElement('pre');
          message.className = 'tool-preview-text-danger';
          message.textContent = `Error rendering diagram: ${error}`;
          ref.current.replaceChildren(message);
        }
      }
    };
    mermaidRenderQueue = mermaidRenderQueue.catch(() => {}).then(renderDiagram);
    return () => { cancelled = true; };
  }, [chart, theme]);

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
          className="mermaid-diagram cursor-pointer rounded-lg border tool-preview-border tool-preview-code-surface p-4 transition-all tool-preview-hover-border-info tool-preview-hover-code-surface"
          onClick={openFullscreen}
          title="Click to expand"
        />
        {/* Subtle expand indicator on hover */}
        <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none">
          <div className="tool-preview-code-surface backdrop-blur-sm rounded-lg px-3 py-2 flex items-center gap-2 tool-preview-text text-sm border tool-preview-border">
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
          <div className="flex items-center justify-between p-3 border-b tool-preview-border tool-preview-code-surface flex-shrink-0">
            <h3 className="text-lg font-semibold tool-preview-text">Diagram</h3>
            <div className="flex items-center gap-2 mr-10">
              {/* Zoom controls */}
              <div className="flex items-center gap-1 tool-preview-code-surface rounded-md border tool-preview-border px-1">
                <button
                  onClick={handleZoomOut}
                  className="p-1.5 tool-preview-hover-surface tool-preview-text tool-preview-hover-text rounded transition-colors"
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
                  className="px-2 py-1 text-xs tool-preview-text tool-preview-hover-text tool-preview-hover-surface rounded transition-colors min-w-[3.5rem]"
                  title="Reset zoom"
                >
                  {Math.round(zoom * 100)}%
                </button>
                <button
                  onClick={handleZoomIn}
                  className="p-1.5 tool-preview-hover-surface tool-preview-text tool-preview-hover-text rounded transition-colors"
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
                className="px-3 py-1.5 tool-preview-code-surface tool-preview-hover-surface tool-preview-text rounded-md border tool-preview-border transition-colors flex items-center gap-2 text-sm"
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
              'flex-1 overflow-hidden min-h-0 tool-preview-code-surface',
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
              <div className="tool-preview-secondary flex items-center justify-center h-full">
                Loading diagram...
              </div>
            )}
          </div>
          {/* Footer hint */}
          <div className="px-4 py-2 border-t tool-preview-border tool-preview-code-surface text-xs tool-preview-secondary flex-shrink-0">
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
 * Accepts session asset links from any Aglit environment.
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

// Native scrollbars are hidden app-wide, so wide code and tables get the shared
// bar for mouse users. It hides itself when nothing overflows.
function MarkdownPre({ className, children, ...props }: ComponentProps<'pre'>) {
  const viewport = useRef<HTMLPreElement>(null);
  return (
    <div className="relative my-3 [&>.aglit-horizontal-scrollbar]:absolute [&>.aglit-horizontal-scrollbar]:bottom-0 [&>.aglit-horizontal-scrollbar]:left-0 [&>.aglit-horizontal-scrollbar:disabled]:hidden">
      <pre className={cn('overflow-x-auto rounded-xl tool-preview-text p-4', className)} {...props} ref={viewport} style={{ margin: 0 }}>
        {children}
      </pre>
      <HorizontalScrollbar target={viewport} label="Scroll code" />
    </div>
  );
}

function MarkdownTable({ className, children, ...props }: ComponentProps<'table'>) {
  const viewport = useRef<HTMLDivElement>(null);
  return (
    <div className="my-4 overflow-hidden rounded-lg border tool-preview-border [&>.aglit-horizontal-scrollbar:disabled]:hidden">
      <div ref={viewport} className="overflow-x-auto">
        <table
          className={cn('w-full min-w-max border-collapse text-sm table-auto', className)}
          {...props}
        >
          {children}
        </table>
      </div>
      <HorizontalScrollbar target={viewport} label="Scroll table" />
    </div>
  );
}

const baseComponents: Components = {
  // Custom image component to handle session asset URLs
  img: ({ src, alt, title, className, style: rawStyle, ...props }) => {
    // Bare session URIs are preprocessed into image syntax, including recordings.
    const mediaKind = getSessionMediaLinkKind(src);
    if (src && mediaKind) {
      return (
        <SessionMediaLink href={src} kind={mediaKind} className={className}>
          {alt || getSessionAssetName(src)}
        </SessionMediaLink>
      );
    }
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
  pre: MarkdownPre,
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
        return <pre className="tool-preview-text-danger">Error rendering math: {normalizedBlockContent}</pre>;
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
          return <code className="tool-preview-text-danger">{rawContent}</code>;
        }
      }

      return (
        <code
          className={cn(
            'px-1 py-0.5 rounded border tool-preview-border tool-preview-code-surface font-mono text-[inherit] tool-preview-text',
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
        className={cn('font-mono text-sm leading-relaxed tool-preview-code-text', 'bg-transparent', className)}
        {...props}
      >
        {children}
      </code>
    );
  },
  a: ({ className, children, ...props }) => (
    <a
      className={cn(
        'markdown-link underline underline-offset-2 transition-colors rounded-sm px-0.5 py-0.5',
        className
      )}
      {...props}
    >
      {children}
    </a>
  ),
  table: MarkdownTable,
  thead: ({ className, children, ...props }) => (
    <thead className={cn('tool-preview-code-surface', className)} {...props}>
      {children}
    </thead>
  ),
  tbody: ({ className, children, ...props }) => (
    <tbody
      className={cn('divide-y tool-preview-divide tool-preview-divide', className)}
      {...props}
    >
      {children}
    </tbody>
  ),
  tr: ({ className, children, ...props }) => (
    <tr
      className={cn('transition-colors tool-preview-hover-surface tool-preview-hover-code-surface', className)}
      {...props}
    >
      {children}
    </tr>
  ),
  th: ({ className, children, ...props }) => (
    <th
      className={cn(
        'px-4 py-2.5 text-left font-semibold tool-preview-raised tool-preview-text border-b tool-preview-border break-words',
        className
      )}
      {...props}
    >
      {children}
    </th>
  ),
  td: ({ className, children, ...props }) => (
    <td
      className={cn('px-4 py-2.5 tool-preview-text tool-preview-text break-words', className)}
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
        let appHref = href;
        let isAppLink = false;
        if (href && typeof window !== 'undefined') {
          try {
            const url = new URL(href, window.location.href);
            const appOrigin = getPublicAppOrigin();
            if (!url.username && !url.password &&
              (url.origin === window.location.origin || url.origin === appOrigin ||
                (url.pathname === '/chats' && isHostedConsoleAlias(url.origin, appOrigin)))) {
              appHref = `${url.pathname}${url.search}${url.hash}`;
              isAppLink = true;
            }
          } catch {}
        }
        if (appHref?.startsWith('/session-resources/')) {
          return (
            <SessionResourceLink href={appHref} scope={sessionResourceScope}>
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
        const inlineImageSrc = href && isSessionImageLink(href) &&
          !excludedInlineMedia.has(getSessionMediaIdentity(href))
          ? resolveImageSrc(href) : undefined;
        if (inlineImageSrc) {
          const label = Children.toArray(children)
            .filter((child): child is string | number => typeof child === 'string' || typeof child === 'number')
            .join('').trim() || undefined;
          // Keep the link text so a sentence still reads, then show the image.
          return (
            <>
              {children}
              <ExpandableSecureImage
                src={inlineImageSrc}
                alt={label}
                dialogTitle={label || 'Image'}
                title={label}
                className={cn('block max-w-full h-auto rounded-lg my-2', className)}
                loading="lazy"
              />
            </>
          );
        }
        if (href && isSessionAssetLink(href)) {
          return (
            <SessionAssetFileLink href={href} className={className}>
              {children}
            </SessionAssetFileLink>
          );
        }
        if (parseLocalFileLink(href) && href) {
          return (
            <LocalFileLink
              key={JSON.stringify([sessionResourceScope, href])}
              href={href}
              scope={sessionResourceScope}
              className={cn('tool-preview-text-info underline underline-offset-2', className)}
            >
              {children}
            </LocalFileLink>
          );
        }
        const isExternalHref = !isAppLink && isExternalLink(href);
        return (
          <a
            href={href}
            className={cn(
              'markdown-link underline underline-offset-2 transition-colors rounded-sm px-0.5 py-0.5',
              className
            )}
            target={isExternalHref ? '_blank' : isAppLink ? undefined : target}
            rel={isExternalHref ? 'noreferrer noopener' : rel}
            onClick={(event: any) => {
              if (typeof onClick === 'function') {
                onClick(event);
              }
              if (event.defaultPrevented || typeof href !== 'string') {
                return;
              }
              if (isAppLink && appHref) {
                if (navigateEmployeeChatLink(appHref, event)) return;
                if (!href.startsWith('#') && !event.metaKey && !event.ctrlKey && !event.shiftKey &&
                  !event.altKey && event.button === 0 && navigateWithinApp(appHref)) {
                  event.preventDefault();
                }
                return;
              }
              if (isExternalHref && openExternalLink(href)) {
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

  // ReactMarkdown filters custom protocols before invoking the media components.
  const urlTransform = useCallback((url: string): string => {
    if (isAnySessionAssetUri(url)) return normalizeMarkdownSessionUri(url);
    // Preserve existing non-media deep links without enabling arbitrary Staging actions.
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
