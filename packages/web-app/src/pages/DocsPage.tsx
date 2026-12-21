import { Children, isValidElement, memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import type { Components } from 'react-markdown';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft, Check, Copy, Terminal } from 'lucide-react';
import cliGuide from '../../../cli/README.md?raw';
import selfHostingGuide from '../content/selfHosting.md?raw';
import { openSourceGuide } from '../content/openSource';
import aglitWordmark from '../../../runtime-ui/src/components/aglit/aglit-wordmark.svg?inline';
import { HorizontalScrollbar } from '../../../runtime-ui/src/components/shared/HorizontalScrollbar';

import { Footer } from '../components/Footer';
import { MarkdownRenderer } from '../components/MarkdownRenderer';
import { downloadMarketing } from '../content/marketingSeo';
import { APP_CHAT_BASE_URL, APP_ORIGIN, WEBSITE_ORIGIN } from '../config';
import './DocsPage.css';

function sectionId(heading: string) {
  return heading.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

// Guide screenshots live beside packages/cli/README.md so GitHub resolves the same `docs/<file>` paths.
const guideImages = import.meta.glob('../../../cli/docs/*.webp', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
function guideImageUrl(src: string | undefined) {
  const name = /^(?:\.\/)?docs\/([A-Za-z0-9._-]+\.webp)$/.exec(src ?? '')?.[1];
  return name ? guideImages[`../../../cli/docs/${name}`] ?? src : src;
}

const guide = `${cliGuide.trimEnd().replace(/^## Self hosting$/m, '## Self-hosting')}\n\n${selfHostingGuide}${openSourceGuide}`;

type DocSection = { id: string; label: string; topics: { id: string; label: string }[] };

// Sections (h2) and their topics (h3), skipping `#` lines inside code fences.
const sections: DocSection[] = [];
let insideFence = false;
for (const line of guide.split('\n')) {
  if (/^\s*(```|~~~)/.test(line)) { insideFence = !insideFence; continue; }
  const match = insideFence ? null : /^(#{2,3}) (.+?)\s*$/.exec(line);
  if (!match) continue;
  const label = match[2].replace(/[`*_]/g, '');
  const entry = { id: sectionId(label), label };
  if (match[1] === '##') sections.push({ ...entry, topics: [] });
  else sections[sections.length - 1]?.topics.push(entry);
}
const sectionOf = new Map(sections.flatMap(section => [
  [section.id, section.id] as const,
  ...section.topics.map(topic => [topic.id, section.id] as const),
]));
const spyIds = sections.flatMap(section => [section.id, ...section.topics.map(topic => topic.id)]);

function headingText(children: ReactNode): string {
  return Children.toArray(children).map(child =>
    isValidElement<{ children?: ReactNode }>(child) ? headingText(child.props.children) : String(child)
  ).join('');
}

function Heading({ level, children, onJump }: {
  level: 2 | 3 | 4;
  children?: ReactNode;
  onJump?: JumpHandler;
}) {
  const id = sectionId(headingText(children));
  const Tag = `h${level}` as const;
  return (
    <Tag id={id} className={`docs-h${level}`}>
      {children}
      <a href={`#${id}`} className="docs-anchor" aria-label={`Link to ${headingText(children)}`} onClick={onJump?.(id)}>#</a>
    </Tag>
  );
}

// Browsers break inline code after hyphens ("curl -" / "fsSL"). Keep short words whole; long ones may wrap.
function InlineCode({ children }: { children?: ReactNode }) {
  const parts = headingText(children).split(/(\s+)/);
  return (
    <code className="docs-inline-code">
      {parts.map((part, index) => part.includes('-') && part.length <= 28
        ? <span key={index} className="docs-nowrap">{part}</span>
        : part)}
    </code>
  );
}

// README links that only resolve beside the file on GitHub or npm.
function guideHref(href: string | undefined) {
  if (href === './LICENSE') return 'https://www.apache.org/licenses/LICENSE-2.0';
  return href?.replace(/^https:\/\/aglit\.ai(?=\/)/, WEBSITE_ORIGIN);
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const preRef = useRef<HTMLPreElement>(null);
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (status === 'idle') return;
    const timer = window.setTimeout(() => setStatus('idle'), 1800);
    return () => window.clearTimeout(timer);
  }, [status]);
  const label = status === 'copied' ? 'Copied' : status === 'failed' ? 'Could not copy. Select the text instead.' : 'Copy code';
  return (
    <div className="docs-code">
      <pre ref={preRef} tabIndex={0}>{children}</pre>
      <HorizontalScrollbar target={preRef} label="Scroll code horizontally" />
      <button
        type="button"
        className="docs-code-copy"
        data-status={status}
        aria-label={label}
        title={label}
        onClick={() => {
          const text = preRef.current?.innerText.replace(/\n+$/, '') ?? '';
          navigator.clipboard.writeText(text).then(() => setStatus('copied'), () => setStatus('failed'));
        }}
      >
        {status === 'copied' ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
      </button>
      <span className="sr-only" role="status">{status === 'idle' ? '' : label}</span>
    </div>
  );
}

type JumpHandler = (id: string) => (event: MouseEvent<HTMLAnchorElement>) => void;

// Memoized so scroll-spy updates in the page shell never re-render the long guide.
const DocsArticle = memo(function DocsArticle({ onJump: jumpTo }: { onJump: JumpHandler }) {
  const components = useMemo<Components>(() => ({
    h1: ({ children }) => <h1 className="docs-h1">{children}</h1>,
    h2: ({ children }) => <Heading level={2} onJump={jumpTo}>{children}</Heading>,
    h3: ({ children }) => <Heading level={3} onJump={jumpTo}>{children}</Heading>,
    h4: ({ children }) => <Heading level={4} onJump={jumpTo}>{children}</Heading>,
    p: ({ children }) => <p className="docs-p">{children}</p>,
    ul: ({ children }) => <ul className="docs-list docs-list-bullets">{children}</ul>,
    ol: ({ children }) => <ol className="docs-list docs-list-numbers">{children}</ol>,
    blockquote: ({ children }) => <blockquote className="docs-callout">{children}</blockquote>,
    pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
    // Fences without a language also arrive here without a class; the pre styles reset them.
    code: ({ className, children }) => className
      ? <code className={className}>{children}</code>
      : <InlineCode>{children}</InlineCode>,
    img: ({ src, alt, title }) => {
      const width = Number(/(?:^|,|:)w=(\d+)/.exec(typeof title === 'string' ? title : '')?.[1]) || undefined;
      return (
        <img
          src={guideImageUrl(typeof src === 'string' ? src : undefined)}
          alt={alt ?? ''}
          loading="lazy"
          style={width ? { width: `${width}px` } : undefined}
          className="docs-img"
        />
      );
    },
    a: ({ href, children }) => (
      <a
        href={guideHref(href)}
        className="docs-link"
        onClick={href?.startsWith('#') ? jumpTo(href.slice(1)) : undefined}
      >
        {children}
      </a>
    ),
  }), [jumpTo]);
  return <MarkdownRenderer content={guide} components={components} />;
});

/** Tracks the heading under the sticky header as the reader scrolls. */
function useActiveHeading() {
  const [activeId, setActiveId] = useState(spyIds[0] ?? '');
  useEffect(() => {
    const elements = spyIds.map(id => document.getElementById(id)).filter((el): el is HTMLElement => Boolean(el));
    let frame = 0;
    const update = () => {
      frame = 0;
      const offset = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
      const line = Math.max(offset, 80) + 24;
      let current = elements[0];
      for (const element of elements) {
        if (element.getBoundingClientRect().top > line) break;
        current = element;
      }
      if (current) setActiveId(current.id);
    };
    const schedule = () => { if (!frame) frame = window.requestAnimationFrame(update); };
    update();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, []);
  return [activeId, setActiveId] as const;
}

export default function DocsPage() {
  const { hash } = useLocation();
  const navigate = useNavigate();
  const [activeId, setActiveId] = useActiveHeading();
  const activeSection = sectionOf.get(activeId) ?? sections[0]?.id;
  const sidebarRef = useRef<HTMLElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const userScrolledTabs = useRef(0);

  // The site body is a scroll container (overflow-x hidden), which pins sticky elements to it instead
  // of the viewport. `clip` keeps horizontal overflow hidden without creating a scroll container.
  useEffect(() => {
    const { overflowX, overflowY } = document.body.style;
    document.body.style.overflowX = 'clip';
    document.body.style.overflowY = 'visible';
    return () => { document.body.style.overflowX = overflowX; document.body.style.overflowY = overflowY; };
  }, []);

  // The sticky header covers the top of the viewport; anchors land below it.
  useEffect(() => {
    const root = document.documentElement;
    const header = document.querySelector<HTMLElement>('.docs-header');
    if (!header) return;
    const previous = root.style.scrollPaddingTop;
    const sync = () => { root.style.scrollPaddingTop = `${header.offsetHeight + 12}px`; };
    const observer = new ResizeObserver(sync);
    observer.observe(header);
    sync();
    return () => { observer.disconnect(); root.style.scrollPaddingTop = previous; };
  }, []);

  useEffect(() => {
    const fragment = hash || window.location.hash;
    if (!fragment) return;
    let id: string;
    try { id = decodeURIComponent(fragment.slice(1)); } catch { return; }
    document.getElementById(id)?.scrollIntoView({ block: 'start', behavior: 'instant' });
  }, [hash]);

  // Keep the active entry visible inside the sidebar and the mobile tab strip without moving the page.
  useEffect(() => {
    const sidebar = sidebarRef.current;
    const link = sidebar?.querySelector<HTMLElement>(`[data-docs-id="${activeId}"]`);
    if (sidebar && link && sidebar.scrollHeight > sidebar.clientHeight) {
      const top = link.offsetTop - sidebar.offsetTop;
      if (top < sidebar.scrollTop + 24 || top > sidebar.scrollTop + sidebar.clientHeight - 48) {
        sidebar.scrollTo({ top: top - sidebar.clientHeight / 3 });
      }
    }
  }, [activeId]);
  useEffect(() => {
    const strip = tabsRef.current;
    const tab = strip?.querySelector<HTMLElement>(`[data-docs-id="${activeSection}"]`);
    if (!strip || !tab || strip.scrollWidth <= strip.clientWidth) return;
    if (Date.now() - userScrolledTabs.current < 1200) return;
    strip.scrollTo({ left: tab.offsetLeft - (strip.clientWidth - tab.offsetWidth) / 2, behavior: 'smooth' });
  }, [activeSection]);

  // In-page jumps replace the hash instead of stacking history entries, so Back (ours or the
  // browser's) returns to the page the reader came from.
  const jumpTo = useCallback<JumpHandler>(id => event => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const target = document.getElementById(id);
    if (!target) return;
    event.preventDefault();
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView({ block: 'start', behavior: reduceMotion ? 'instant' : 'smooth' });
    window.history.replaceState(window.history.state, '', `#${id}`);
    setActiveId(id);
  }, [setActiveId]);
  const goBack = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    let sameSiteReferrer = false;
    try { sameSiteReferrer = Boolean(document.referrer) && new URL(document.referrer).origin === window.location.origin; } catch { /* no referrer */ }
    const routerIndex = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (routerIndex > 0 || (sameSiteReferrer && window.history.length > 1)) {
      event.preventDefault();
      navigate(-1);
    }
  };

  return (
    <div className="aglit-docs min-h-screen bg-[var(--aglit-canvas)] text-[var(--aglit-ink)]">
      <header className="docs-header">
        <div className="docs-topbar">
          <a href="/" className="docs-back" onClick={goBack} aria-label="Back">
            <ArrowLeft size={17} aria-hidden="true" />
            <span className="docs-back-label">Back</span>
          </a>
          <span className="docs-topbar-divider" aria-hidden="true" />
          <Link to="/" className="docs-brand" aria-label="Aglit home">
            <img src={aglitWordmark} alt="Aglit" width={1583} height={152} />
          </Link>
          <span className="docs-brand-section">Docs</span>
          <nav className="docs-topbar-actions" aria-label="Aglit">
            <Link to={downloadMarketing.path} className="docs-topbar-link">Download</Link>
            <a href={APP_CHAT_BASE_URL || APP_ORIGIN} className="docs-topbar-button">
              <Terminal size={15} aria-hidden="true" />
              Console
            </a>
          </nav>
        </div>
        <div className="docs-tabs">
          <div
            ref={tabsRef}
            className="docs-tabs-scroll"
            role="navigation"
            aria-label="Guide sections"
            onPointerDown={() => { userScrolledTabs.current = Date.now(); }}
            onWheel={() => { userScrolledTabs.current = Date.now(); }}
          >
            <div className="docs-tabs-list">
              {sections.map(section => (
                <a
                  key={section.id}
                  href={`#${section.id}`}
                  data-docs-id={section.id}
                  aria-current={section.id === activeSection ? 'location' : undefined}
                  onClick={jumpTo(section.id)}
                >
                  {section.label}
                </a>
              ))}
            </div>
          </div>
          <HorizontalScrollbar target={tabsRef} label="Scroll guide sections" onScrollIntent={() => { userScrolledTabs.current = Date.now(); }} />
        </div>
      </header>

      <div className="docs-layout">
        <nav ref={sidebarRef} className="docs-sidebar" aria-label="On this page">
          <p className="docs-sidebar-title">Guide</p>
          <ol>
            {sections.map(section => {
              const open = section.id === activeSection;
              return (
                <li key={section.id}>
                  <a
                    href={`#${section.id}`}
                    data-docs-id={section.id}
                    className="docs-sidebar-section"
                    aria-current={section.id === activeId ? 'location' : open ? 'true' : undefined}
                    onClick={jumpTo(section.id)}
                  >
                    {section.label}
                  </a>
                  {open && section.topics.length > 0 && (
                    <ol className="docs-sidebar-topics">
                      {section.topics.map(topic => (
                        <li key={topic.id}>
                          <a
                            href={`#${topic.id}`}
                            data-docs-id={topic.id}
                            aria-current={topic.id === activeId ? 'location' : undefined}
                            onClick={jumpTo(topic.id)}
                          >
                            {topic.label}
                          </a>
                        </li>
                      ))}
                    </ol>
                  )}
                </li>
              );
            })}
          </ol>
        </nav>

        <main className="docs-article min-w-0">
          <p className="docs-eyebrow">Documentation</p>
          <DocsArticle onJump={jumpTo} />
        </main>
      </div>
      <Footer />
    </div>
  );
}
