import { useEffect } from 'react';
import { Link, useParams } from 'react-router-dom';

import { BLOG_POSTS_BY_SLUG, BLOG_TOPICS_BY_SLUG } from '../content/blogPosts';
import { useTypedTranslation } from '../i18n';

export function BlogPostPage(): React.JSX.Element {
  const { t } = useTypedTranslation();
  const { slug } = useParams<{ slug: string }>();
  const post = slug ? BLOG_POSTS_BY_SLUG[slug] : undefined;
  const topic = post ? BLOG_TOPICS_BY_SLUG[post.topic] : undefined;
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
      <div className="min-h-screen overflow-y-auto bg-slate-950 bg-gradient-to-br from-slate-950 via-slate-900/70 to-slate-950 text-blue-100">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-12 sm:px-6 lg:px-8">
          <Link
            to="/blog"
            className="inline-flex items-center gap-2 text-sm font-semibold text-blue-300/80 transition-colors hover:text-cyan-300"
          >
            <span aria-hidden="true">←</span> {t('webApp.blog.post.backToBlog')}
          </Link>
          <h1 className="text-4xl font-semibold text-white">
            {t('webApp.blog.post.notFoundTitle')}
          </h1>
          <p className="text-blue-200/80">{t('webApp.blog.post.notFoundBody')}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen overflow-y-auto bg-slate-950 bg-gradient-to-br from-slate-950 via-slate-900/70 to-slate-950 text-blue-100">
      <article className="mx-auto w-full max-w-4xl px-4 py-10 sm:px-6 lg:px-8">
        <header className="mb-8 space-y-4">
          <Link
            to="/blog"
            className="inline-flex items-center gap-2 text-sm font-semibold text-blue-300/80 transition-colors hover:text-cyan-300"
          >
            <span aria-hidden="true">←</span> {t('webApp.blog.post.backToBlog')}
          </Link>
          <div className="flex flex-wrap items-center gap-3 text-xs text-blue-200/70">
            <span>{new Date(post.publishedAt).toLocaleDateString(undefined, { timeZone: 'UTC' })}</span>
            <span>•</span>
            <span>{post.readTime}</span>
          </div>
          <h1 className="text-4xl font-semibold tracking-tight text-white sm:text-5xl">
            {post.title}
          </h1>
          <p className="text-lg text-blue-200/80">{post.summary}</p>
        </header>

        <main
          className="space-y-8 rounded-3xl border border-blue-400/20 bg-slate-900/60 p-6 shadow-[0_0_60px_rgba(59,130,246,0.12)] backdrop-blur"
          data-analytics-section="article_content"
        >
          {post.sections.map(section => (
            <section key={section.heading} className="space-y-3">
              <h2 className="text-2xl font-semibold text-white">{section.heading}</h2>
              {section.paragraphs.map(paragraph => (
                <p key={paragraph} className="text-blue-200/80">
                  {paragraph}
                </p>
              ))}
              {section.links && section.links.length > 0 && (
                <ul className="ml-4 list-disc space-y-2 text-blue-100/85">
                  {section.links.map(link => (
                    <li key={link.url}>
                      <a href={link.url} className="text-cyan-300 underline underline-offset-4 hover:text-cyan-200">
                        {link.label}
                      </a>
                    </li>
                  ))}
                </ul>
              )}
              {section.bullets && section.bullets.length > 0 && (
                <ul className="ml-4 list-disc space-y-2 text-blue-100/85">
                  {section.bullets.map(item => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              )}
            </section>
          ))}

          {topic && (
            <section
              className="space-y-3 border-t border-blue-400/20 pt-8"
              data-analytics-section="topic_cluster"
            >
              <h2 className="text-2xl font-semibold text-white">
                {t('webApp.blog.post.topicClusterTitle')}
              </h2>
              <p className="text-blue-200/80">{topic.summary}</p>
              <Link
                to={`/blog/topic/${topic.slug}`}
                className="inline-flex items-center gap-2 text-sm font-semibold text-cyan-300 transition-colors hover:text-cyan-200"
              >
                {t('webApp.blog.post.viewCluster', { title: topic.title })}{' '}
                <span aria-hidden="true">→</span>
              </Link>
            </section>
          )}

          {relatedPosts.length > 0 && (
            <section
              className="space-y-3 border-t border-blue-400/20 pt-8"
              data-analytics-section="related_guides"
            >
              <h2 className="text-2xl font-semibold text-white">
                {t('webApp.blog.post.relatedGuidesTitle')}
              </h2>
              <div className="grid gap-3 sm:grid-cols-2">
                {relatedPosts.map(related => (
                  <Link
                    key={related.slug}
                    to={`/blog/${related.slug}`}
                    className="rounded-xl border border-blue-300/20 bg-slate-900/70 p-4 transition-colors hover:border-cyan-300/40 hover:bg-slate-800/70"
                  >
                    <h3 className="text-sm font-semibold text-cyan-200">{related.title}</h3>
                    <p className="mt-2 text-sm text-blue-200/80">{related.summary}</p>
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
