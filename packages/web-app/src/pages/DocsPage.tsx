import { Children, isValidElement, useEffect, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import cliGuide from '../../../cli/README.md?raw';
import selfHostingGuide from '../content/selfHosting.md?raw';

import { Footer } from '../components/Footer';
import { MarkdownRenderer } from '../components/MarkdownRenderer';
import { downloadMarketing } from '../content/marketingSeo';
import { WEBSITE_ORIGIN } from '../config';

function sectionId(heading: string) {
  return heading.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

// Guide screenshots live beside packages/cli/README.md so GitHub resolves the same `docs/<file>` paths.
const guideImages = import.meta.glob('../../../cli/docs/*.webp', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
function guideImageUrl(src: string | undefined) {
  const name = /^(?:\.\/)?docs\/([A-Za-z0-9._-]+\.webp)$/.exec(src ?? '')?.[1];
  return name ? guideImages[`../../../cli/docs/${name}`] ?? src : src;
}

const guide = `${cliGuide.trimEnd().replace(/^## Self hosting$/m, '## Self-hosting')}\n\n${selfHostingGuide}`;
const sections = Array.from(guide.matchAll(/^## (.+)$/gm), match => match[1]);

function headingText(children: ReactNode): string {
  return Children.toArray(children).map(child =>
    isValidElement<{ children?: ReactNode }>(child) ? headingText(child.props.children) : String(child)
  ).join('');
}

export default function DocsPage() {
  const { hash } = useLocation();
  useEffect(() => {
    const fragment = hash || window.location.hash;
    if (!fragment) return;
    let id: string;
    try { id = decodeURIComponent(fragment.slice(1)); } catch { return; }
    document.getElementById(id)?.scrollIntoView({ block: 'start', behavior: 'instant' });
  }, [hash]);
  return (
    <div className="aglit-docs min-h-screen bg-[var(--aglit-canvas)] text-[var(--aglit-ink)]">
      <div className="mx-auto max-w-6xl px-4 pb-16 pt-10 sm:px-8">
        <Link to="/" className="text-sm font-semibold text-[var(--aglit-muted-ink)] underline-offset-4 hover:underline">
          Back to Aglit
        </Link>
        <Link to={downloadMarketing.path} className="ml-5 inline-block text-sm font-semibold underline underline-offset-4">
          {downloadMarketing.label}
        </Link>
        <div className="mt-8 grid gap-9 lg:grid-cols-[12rem_minmax(0,48rem)] lg:gap-12">
          <nav
            aria-label="On this page"
            className="flex flex-wrap content-start gap-x-4 gap-y-2 self-start border-b border-[var(--aglit-divider)] pb-4 lg:sticky lg:top-10 lg:flex-col lg:gap-3 lg:border-b-0 lg:border-l lg:pb-0 lg:pl-4"
          >
            {sections.map(heading => (
              <a
                key={heading}
                href={'#' + sectionId(heading)}
                className="text-sm font-medium text-[var(--aglit-muted-ink)] underline-offset-4 hover:underline"
              >
                {heading}
              </a>
            ))}
          </nav>

          <main className="min-w-0">
            <MarkdownRenderer
              content={guide}
              components={{
                h1: ({ children }) => (
                  <h1 className="mb-5 text-3xl font-semibold tracking-tight sm:text-5xl">{children}</h1>
                ),
                h2: ({ children }) => (
                  <h2
                    id={sectionId(headingText(children))}
                    className="mb-4 mt-12 scroll-mt-8 border-t border-[var(--aglit-divider)] pt-6 text-2xl font-semibold tracking-tight"
                  >
                    {children}
                  </h2>
                ),
                h3: ({ children }) => (
                  <h3 id={sectionId(headingText(children))} className="mb-3 mt-7 scroll-mt-8 text-lg font-semibold">{children}</h3>
                ),
                h4: ({ children }) => (
                  <h4 id={sectionId(headingText(children))} className="mb-2 mt-5 scroll-mt-8 font-semibold">{children}</h4>
                ),
                p: ({ children }) => <p className="mb-4 leading-relaxed text-[var(--aglit-muted-ink)]">{children}</p>,
                ul: ({ children }) => (
                  <ul className="mb-5 list-disc space-y-2 pl-5 leading-relaxed text-[var(--aglit-muted-ink)]">{children}</ul>
                ),
                ol: ({ children }) => (
                  <ol className="mb-5 list-decimal space-y-2 pl-5 leading-relaxed text-[var(--aglit-muted-ink)]">{children}</ol>
                ),
                blockquote: ({ children }) => (
                  <blockquote className="mb-5 border-l-2 border-[var(--aglit-divider)] pl-4">
                    {children}
                  </blockquote>
                ),
                pre: ({ children }) => (
                  <pre className="mb-5 overflow-x-auto rounded-lg border border-[var(--aglit-divider)] bg-[var(--aglit-sunken)] p-4 text-sm leading-relaxed text-[var(--aglit-color-on-code)] [&_code]:p-0 [&_code]:text-inherit">{children}</pre>
                ),
                code: ({ className, children }) => (
                  <code className={className ?? 'rounded bg-[var(--aglit-sunken)] px-1 py-0.5 text-[0.88em] text-[var(--aglit-color-on-code)]'}>{children}</code>
                ),
                img: ({ src, alt, title }) => {
                  const width = Number(/(?:^|,|:)w=(\d+)/.exec(typeof title === 'string' ? title : '')?.[1]) || undefined;
                  return (
                    <img
                      src={guideImageUrl(typeof src === 'string' ? src : undefined)}
                      alt={alt ?? ''}
                      loading="lazy"
                      style={width ? { width: `${width}px` } : undefined}
                      className="my-2 max-w-full rounded-lg border border-[var(--aglit-divider)]"
                    />
                  );
                },
                a: ({ href, children }) => (
                  <a
                    href={href?.replace(/^https:\/\/aglit\.ai(?=\/)/, WEBSITE_ORIGIN)}
                    className="font-medium text-[var(--aglit-color-link)] underline underline-offset-4"
                  >
                    {children}
                  </a>
                ),
              }}
            />
          </main>
        </div>
      </div>
      <Footer />
    </div>
  );
}
