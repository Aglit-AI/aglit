import { useEffect } from 'react';
import { Link } from 'react-router-dom';

import { BLOG_POSTS } from '../content/blogPosts';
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
    <div className="min-h-screen overflow-y-auto bg-white font-sans text-black">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-8 px-4 py-10 sm:px-6 lg:px-8">
        <header className="space-y-4">
          <Link
            to="/"
            className="inline-flex items-center gap-2 text-sm font-semibold text-neutral-700 transition-colors hover:text-black"
          >
            <span aria-hidden="true">←</span> {t('webApp.blog.index.backToAglit')}
          </Link>
          <h1 className="text-4xl font-semibold tracking-tight text-black sm:text-5xl">
            {t('webApp.blog.index.title')}
          </h1>
          <p className="max-w-3xl text-lg text-neutral-600">{t('webApp.blog.index.subtitle')}</p>
        </header>

        <main className="space-y-8">
          <section className="grid gap-5" data-analytics-section="blog_articles">
            {BLOG_POSTS.map(post => (
              <article
                key={post.slug}
                className="rounded-2xl border border-neutral-200 bg-white p-6"
              >
                <div className="mb-2 flex flex-wrap items-center gap-3 text-xs text-neutral-500">
                  <span>{new Date(post.publishedAt).toLocaleDateString()}</span>
                  <span>•</span>
                  <span>{post.readTime}</span>
                </div>
                <h2 className="text-2xl font-semibold text-black">
                  <Link to={`/blog/${post.slug}`} className="hover:underline transition-colors">
                    {post.title}
                  </Link>
                </h2>
                <p className="mt-3 text-neutral-600">{post.summary}</p>
                <Link
                  to={`/blog/${post.slug}`}
                  className="mt-5 inline-flex items-center gap-2 text-sm font-semibold text-black hover:text-black"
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
