import { useEffect } from 'react';
import { Link, useParams } from 'react-router-dom';

import { BLOG_AUTHOR, BLOG_POSTS_BY_SLUG } from '../content/blogPosts';
import { cliSetup, downloadMarketing } from '../content/marketingSeo';
import { useTypedTranslation } from '../i18n';

export function BlogPostPage(): React.JSX.Element {
  const { t } = useTypedTranslation();
  const { slug } = useParams<{ slug: string }>();
  const post = slug ? BLOG_POSTS_BY_SLUG[slug] : undefined;
  const relatedPosts =
    post?.relatedSlugs
      .map(relatedSlug => BLOG_POSTS_BY_SLUG[relatedSlug])
      .filter(related => Boolean(related) && related.slug !== post.slug) ?? [];

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'auto';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  if (!post) {
    return (
      <div className="min-h-screen overflow-y-auto bg-[var(--aglit-color-canvas)] font-sans text-[var(--aglit-color-text)]">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-12 sm:px-6 lg:px-8">
          <Link
            to="/blog/"
            className="inline-flex items-center gap-2 text-sm font-semibold text-[var(--aglit-color-text)] transition-colors hover:text-[var(--aglit-color-text)]"
          >
            <span aria-hidden="true">←</span> {t('webApp.blog.post.backToBlog')}
          </Link>
          <h1 className="text-4xl font-semibold text-[var(--aglit-color-text)]">
            {t('webApp.blog.post.notFoundTitle')}
          </h1>
          <p className="leading-relaxed text-[var(--aglit-color-secondary)]">{t('webApp.blog.post.notFoundBody')}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen overflow-y-auto bg-[var(--aglit-color-canvas)] font-sans text-[var(--aglit-color-text)]">
      <article className="mx-auto w-full max-w-4xl px-4 py-10 sm:px-6 lg:px-8">
        <header className="mb-8 space-y-4">
          <Link
            to="/blog/"
            className="inline-flex items-center gap-2 text-sm font-semibold text-[var(--aglit-color-text)] transition-colors hover:text-[var(--aglit-color-text)]"
          >
            <span aria-hidden="true">←</span> {t('webApp.blog.post.backToBlog')}
          </Link>
          <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--aglit-color-secondary)]">
            <span>By {BLOG_AUTHOR}</span>
            <span>•</span>
            <span>{new Date(post.publishedAt).toLocaleDateString(undefined, { timeZone: 'UTC' })}</span>
            <span>•</span>
            <span>{post.readTime}</span>
          </div>
          <h1 className="text-4xl font-semibold tracking-tight text-[var(--aglit-color-text)] sm:text-5xl">
            {post.title}
          </h1>
          <p className="text-lg text-[var(--aglit-color-secondary)]">{post.summary}</p>
        </header>

        <main
          className="space-y-10 border-t border-[var(--aglit-color-border)] pt-8"
          data-analytics-section="article_content"
        >
          {post.sections.map(section => (
            <section key={section.heading} className="space-y-3">
              <h2 className="text-2xl font-semibold text-[var(--aglit-color-text)]">{section.heading}</h2>
              {section.paragraphs.map(paragraph => (
                <p key={paragraph} className="leading-relaxed text-[var(--aglit-color-secondary)]">
                  {paragraph.split(/(`[^`]+`)/g).map((part, index) =>
                    index % 2 ? <code key={index} className="break-words text-[0.94em] font-semibold">{part.slice(1, -1)}</code> : part
                  )}
                </p>
              ))}
              {section.code && (
                <pre className="whitespace-pre-wrap break-words rounded-xl bg-slate-950 p-4 text-sm leading-6 text-slate-50">
                  <code>{section.code}</code>
                </pre>
              )}
              {section.links && section.links.length > 0 && (
                <ul className="ml-4 list-disc space-y-2 text-[var(--aglit-color-text)]">
                  {section.links.map(link => (
                    <li key={link.url}>
                      <a href={link.url} className="text-[var(--aglit-color-text)] underline underline-offset-4 hover:text-[var(--aglit-color-text)]">
                        {link.label}
                      </a>
                    </li>
                  ))}
                </ul>
              )}
              {section.bullets && section.bullets.length > 0 && (
                <ul className="ml-4 list-disc space-y-2 text-[var(--aglit-color-text)]">
                  {section.bullets.map(item => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              )}
            </section>
          ))}

          <nav aria-label="Get started" data-analytics-section="blog_setup"
            className="flex flex-wrap items-center gap-5 border-t border-[var(--aglit-color-border)] pt-6 text-sm font-semibold">
            <a href={cliSetup.href} className="underline underline-offset-4">{cliSetup.label}</a>
            <a href={downloadMarketing.path} data-analytics-label="blog_download" className="underline underline-offset-4">
              {downloadMarketing.label}
            </a>
          </nav>
          {relatedPosts.length > 0 && (
            <section
              className="space-y-3 border-t border-[var(--aglit-color-border)] pt-8"
              data-analytics-section="related_guides"
            >
              <h2 className="text-2xl font-semibold text-[var(--aglit-color-text)]">
                {t('webApp.blog.post.relatedGuidesTitle')}
              </h2>
              <div className="grid gap-3 sm:grid-cols-2">
                {relatedPosts.map(related => (
                  <Link
                    key={related.slug}
                    to={`/blog/${related.slug}/`}
                    className="rounded-xl border border-[var(--aglit-color-border)] bg-[var(--aglit-color-surface)] p-4 transition-colors hover:border-[var(--aglit-color-focus)] hover:bg-[var(--aglit-color-raised)]"
                  >
                    <h3 className="text-sm font-semibold text-[var(--aglit-color-text)]">{related.title}</h3>
                    <p className="mt-2 text-sm text-[var(--aglit-color-secondary)]">{related.summary}</p>
                  </Link>
                ))}
              </div>
            </section>
          )}
        </main>
      </article>
    </div>
  );
}
