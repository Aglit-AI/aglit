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
      <div className="min-h-screen overflow-y-auto bg-slate-950 bg-gradient-to-br from-slate-950 via-slate-900/70 to-slate-950 text-blue-100">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-12 sm:px-6 lg:px-8">
          <Link
            to="/blog"
            className="inline-flex items-center gap-2 text-sm font-semibold text-blue-300/80 transition-colors hover:text-cyan-300"
          >
            <span aria-hidden="true">←</span> {t('webApp.blog.topic.backToBlog')}
          </Link>
          <h1 className="text-4xl font-semibold text-white">
            {t('webApp.blog.topic.notFoundTitle')}
          </h1>
          <p className="text-blue-200/80">{t('webApp.blog.topic.notFoundBody')}</p>
        </div>
      </div>
    );
  }

  const posts = BLOG_POSTS.filter(post => post.topic === topic.slug);
  const relatedTopics = BLOG_TOPICS.filter(candidate => candidate.slug !== topic.slug);

  return (
    <div className="min-h-screen overflow-y-auto bg-slate-950 bg-gradient-to-br from-slate-950 via-slate-900/70 to-slate-950 text-blue-100">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-10 px-4 py-10 sm:px-6 lg:px-8">
        <header className="space-y-4">
          <Link
            to="/blog"
            className="inline-flex items-center gap-2 text-sm font-semibold text-blue-300/80 transition-colors hover:text-cyan-300"
          >
            <span aria-hidden="true">←</span> {t('webApp.blog.topic.backToBlog')}
          </Link>
          <h1 className="text-4xl font-semibold tracking-tight text-white sm:text-5xl">
            {topic.title}
          </h1>
          <p className="max-w-3xl text-lg text-blue-200/80">{topic.summary}</p>
        </header>

        <main className="space-y-8">
          <section className="grid gap-5" data-analytics-section="topic_articles">
            {posts.map(post => (
              <article
                key={post.slug}
                className="rounded-2xl border border-blue-400/20 bg-slate-900/60 p-6 shadow-[0_0_40px_rgba(59,130,246,0.12)] backdrop-blur"
              >
                <div className="mb-2 flex flex-wrap items-center gap-3 text-xs text-blue-200/70">
                  <span>{new Date(post.publishedAt).toLocaleDateString()}</span>
                  <span>•</span>
                  <span>{post.readTime}</span>
                </div>
                <h2 className="text-2xl font-semibold text-white">
                  <Link to={`/blog/${post.slug}`} className="transition-colors hover:text-cyan-200">
                    {post.title}
                  </Link>
                </h2>
                <p className="mt-3 text-blue-200/80">{post.summary}</p>
                <Link
                  to={`/blog/${post.slug}`}
                  className="mt-5 inline-flex items-center gap-2 text-sm font-semibold text-cyan-300 transition-colors hover:text-cyan-200"
                >
                  {t('webApp.blog.topic.readArticle')} <span aria-hidden="true">→</span>
                </Link>
              </article>
            ))}
          </section>

          <section
            className="rounded-2xl border border-blue-400/20 bg-slate-900/50 p-6"
            data-analytics-section="related_topics"
          >
            <h2 className="text-xl font-semibold text-white">
              {t('webApp.blog.topic.relatedTopicsTitle')}
            </h2>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              {relatedTopics.map(relatedTopic => (
                <Link
                  key={relatedTopic.slug}
                  to={`/blog/topic/${relatedTopic.slug}`}
                  className="rounded-xl border border-blue-300/20 bg-slate-900/60 p-4 transition-colors hover:border-cyan-300/40 hover:bg-slate-800/60"
                >
                  <h3 className="text-sm font-semibold text-cyan-200">{relatedTopic.title}</h3>
                  <p className="mt-2 text-sm text-blue-200/80">{relatedTopic.summary}</p>
                </Link>
              ))}
            </div>
          </section>
        </main>
      </div>
    </div>
  );
}
