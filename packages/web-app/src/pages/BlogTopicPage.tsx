import { useEffect } from 'react';
import { Link, useParams } from 'react-router-dom';

import {
  BLOG_POSTS,
  BLOG_TOPICS,
  BLOG_TOPICS_BY_SLUG,
  type BlogTopicSlug,
} from '../content/blogPosts';
import { useTypedTranslation } from '../i18n';

export function BlogTopicPage(): React.JSX.Element {
  const { t } = useTypedTranslation();
  const { topicSlug } = useParams<{ topicSlug: BlogTopicSlug }>();
  const topic = topicSlug ? BLOG_TOPICS_BY_SLUG[topicSlug] : undefined;

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'auto';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  if (!topic) {
    return (
      <div className="min-h-screen overflow-y-auto bg-white font-sans text-black">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-12 sm:px-6 lg:px-8">
          <Link
            to="/blog"
            className="inline-flex items-center gap-2 text-sm font-semibold text-neutral-700 transition-colors hover:text-black"
          >
            <span aria-hidden="true">←</span> {t('webApp.blog.topic.backToBlog')}
          </Link>
          <h1 className="text-4xl font-semibold text-black">
            {t('webApp.blog.topic.notFoundTitle')}
          </h1>
          <p className="leading-relaxed text-neutral-600">{t('webApp.blog.topic.notFoundBody')}</p>
        </div>
      </div>
    );
  }

  const posts = BLOG_POSTS.filter(post => post.topic === topic.slug);
  const relatedTopics = BLOG_TOPICS.filter(candidate => candidate.slug !== topic.slug);

  return (
    <div className="min-h-screen overflow-y-auto bg-white font-sans text-black">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-10 px-4 py-10 sm:px-6 lg:px-8">
        <header className="space-y-4">
          <Link
            to="/blog"
            className="inline-flex items-center gap-2 text-sm font-semibold text-neutral-700 transition-colors hover:text-black"
          >
            <span aria-hidden="true">←</span> {t('webApp.blog.topic.backToBlog')}
          </Link>
          <h1 className="text-4xl font-semibold tracking-tight text-black sm:text-5xl">
            {topic.title}
          </h1>
          <p className="max-w-3xl text-lg text-neutral-600">{topic.summary}</p>
        </header>

        <main className="space-y-8">
          <section className="grid gap-5" data-analytics-section="topic_articles">
            {posts.map(post => (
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
                  <Link to={`/blog/${post.slug}`} className="transition-colors hover:text-black">
                    {post.title}
                  </Link>
                </h2>
                <p className="mt-3 text-neutral-600">{post.summary}</p>
                <Link
                  to={`/blog/${post.slug}`}
                  className="mt-5 inline-flex items-center gap-2 text-sm font-semibold text-black transition-colors hover:text-black"
                >
                  {t('webApp.blog.topic.readArticle')} <span aria-hidden="true">→</span>
                </Link>
              </article>
            ))}
          </section>

          <section
            className="rounded-2xl border border-neutral-200 bg-white p-6"
            data-analytics-section="related_topics"
          >
            <h2 className="text-xl font-semibold text-black">
              {t('webApp.blog.topic.relatedTopicsTitle')}
            </h2>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              {relatedTopics.map(relatedTopic => (
                <Link
                  key={relatedTopic.slug}
                  to={`/blog/topic/${relatedTopic.slug}`}
                  className="rounded-xl border border-neutral-200 bg-white p-4 transition-colors hover:border-neutral-400 hover:bg-neutral-50"
                >
                  <h3 className="text-sm font-semibold text-black">{relatedTopic.title}</h3>
                  <p className="mt-2 text-sm text-neutral-600">{relatedTopic.summary}</p>
                </Link>
              ))}
            </div>
          </section>
        </main>
      </div>
    </div>
  );
}
