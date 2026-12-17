import { useEffect } from 'react';
import { Link } from 'react-router-dom';

import { BLOG_AUTHOR, BLOG_POSTS } from '../content/blogPosts';
import { cliSetup, downloadMarketing } from '../content/marketingSeo';
import { useTypedTranslation } from '../i18n';

export function BlogIndexPage(): React.JSX.Element {
  const { t } = useTypedTranslation();
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'auto';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  return (
    <div className="min-h-screen overflow-y-auto bg-[var(--aglit-color-canvas)] font-sans text-[var(--aglit-color-text)]">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-8 px-4 py-10 sm:px-6 lg:px-8">
        <header className="space-y-4">
          <Link
            to="/"
            className="inline-flex items-center gap-2 text-sm font-semibold text-[var(--aglit-color-text)] transition-colors hover:text-[var(--aglit-color-text)]"
          >
            <span aria-hidden="true">←</span> {t('webApp.blog.index.backToAglit')}
          </Link>
          <h1 className="text-4xl font-semibold tracking-tight text-[var(--aglit-color-text)] sm:text-5xl">
            {t('webApp.blog.index.title')}
          </h1>
          <p className="max-w-3xl text-lg text-[var(--aglit-color-secondary)]">{t('webApp.blog.index.subtitle')}</p>
          <nav aria-label="Blog links" className="flex flex-wrap gap-x-6 gap-y-3 text-sm font-semibold underline underline-offset-4">
            <a href={cliSetup.href}>{cliSetup.label}</a>
            <a href={downloadMarketing.path}>{downloadMarketing.label}</a>
            <a href="/rss.xml">RSS feed</a>
          </nav>
        </header>

        <main className="space-y-8">
          <section className="grid gap-5" data-analytics-section="blog_articles">
            {BLOG_POSTS.map(post => (
              <article
                key={post.slug}
                className="rounded-2xl border border-[var(--aglit-color-border)] bg-[var(--aglit-color-surface)] p-6"
              >
                <div className="mb-2 flex flex-wrap items-center gap-3 text-xs text-[var(--aglit-color-secondary)]">
                  <span>By {BLOG_AUTHOR}</span>
                  <span>•</span>
                  <span>{new Date(post.publishedAt).toLocaleDateString(undefined, { timeZone: 'UTC' })}</span>
                  <span>•</span>
                  <span>{post.readTime}</span>
                </div>
                <h2 className="text-2xl font-semibold text-[var(--aglit-color-text)]">
                  <Link to={`/blog/${post.slug}/`} className="hover:underline transition-colors">
                    {post.title}
                  </Link>
                </h2>
                <p className="mt-3 text-[var(--aglit-color-secondary)]">{post.summary}</p>
                <Link
                  to={`/blog/${post.slug}/`}
                  className="mt-5 inline-flex items-center gap-2 text-sm font-semibold text-[var(--aglit-color-text)] hover:text-[var(--aglit-color-text)]"
                >
                  {t('webApp.blog.topic.readArticle')} <span aria-hidden="true">→</span>
                </Link>
              </article>
            ))}
          </section>
        </main>
      </div>
    </div>
  );
}
