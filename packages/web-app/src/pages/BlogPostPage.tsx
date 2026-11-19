import { useEffect } from 'react';
import { Link, useParams } from 'react-router-dom';

import { BLOG_POSTS_BY_SLUG } from '../content/blogPosts';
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
      <div className="min-h-screen overflow-y-auto bg-white font-sans text-black">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-12 sm:px-6 lg:px-8">
          <Link
            to="/blog"
            className="inline-flex items-center gap-2 text-sm font-semibold text-neutral-700 transition-colors hover:text-black"
          >
            <span aria-hidden="true">←</span> {t('webApp.blog.post.backToBlog')}
          </Link>
          <h1 className="text-4xl font-semibold text-black">
            {t('webApp.blog.post.notFoundTitle')}
          </h1>
          <p className="leading-relaxed text-neutral-600">{t('webApp.blog.post.notFoundBody')}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen overflow-y-auto bg-white font-sans text-black">
      <article className="mx-auto w-full max-w-4xl px-4 py-10 sm:px-6 lg:px-8">
        <header className="mb-8 space-y-4">
          <Link
            to="/blog"
            className="inline-flex items-center gap-2 text-sm font-semibold text-neutral-700 transition-colors hover:text-black"
          >
            <span aria-hidden="true">←</span> {t('webApp.blog.post.backToBlog')}
          </Link>
          <div className="flex flex-wrap items-center gap-3 text-xs text-neutral-500">
            <span>{new Date(post.publishedAt).toLocaleDateString(undefined, { timeZone: 'UTC' })}</span>
            <span>•</span>
            <span>{post.readTime}</span>
          </div>
          <h1 className="text-4xl font-semibold tracking-tight text-black sm:text-5xl">
            {post.title}
          </h1>
          <p className="text-lg text-neutral-600">{post.summary}</p>
        </header>

        <main
          className="space-y-10 border-t border-neutral-200 pt-8"
          data-analytics-section="article_content"
        >
          {post.sections.map(section => (
            <section key={section.heading} className="space-y-3">
              <h2 className="text-2xl font-semibold text-black">{section.heading}</h2>
              {section.paragraphs.map(paragraph => (
                <p key={paragraph} className="leading-relaxed text-neutral-600">
                  {paragraph}
                </p>
              ))}
              {section.links && section.links.length > 0 && (
                <ul className="ml-4 list-disc space-y-2 text-neutral-700">
                  {section.links.map(link => (
                    <li key={link.url}>
                      <a href={link.url} className="text-black underline underline-offset-4 hover:text-black">
                        {link.label}
                      </a>
                    </li>
                  ))}
                </ul>
              )}
              {section.bullets && section.bullets.length > 0 && (
                <ul className="ml-4 list-disc space-y-2 text-neutral-700">
                  {section.bullets.map(item => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              )}
            </section>
          ))}

          {relatedPosts.length > 0 && (
            <section
              className="space-y-3 border-t border-neutral-200 pt-8"
              data-analytics-section="related_guides"
            >
              <h2 className="text-2xl font-semibold text-black">
                {t('webApp.blog.post.relatedGuidesTitle')}
              </h2>
              <div className="grid gap-3 sm:grid-cols-2">
                {relatedPosts.map(related => (
                  <Link
                    key={related.slug}
                    to={`/blog/${related.slug}`}
                    className="rounded-xl border border-neutral-200 bg-white p-4 transition-colors hover:border-neutral-400 hover:bg-neutral-50"
                  >
                    <h3 className="text-sm font-semibold text-black">{related.title}</h3>
                    <p className="mt-2 text-sm text-neutral-600">{related.summary}</p>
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
