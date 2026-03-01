import { useEffect } from 'react';
import { Link } from 'react-router-dom';

import { BLOG_POSTS, BLOG_TOPICS } from '../content/blogPosts';

export function BlogIndexPage(): React.JSX.Element {
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'auto';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  return (
    <div className="min-h-screen overflow-y-auto bg-slate-950 bg-gradient-to-br from-slate-950 via-slate-900/70 to-slate-950 text-blue-100">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-8 px-4 py-10 sm:px-6 lg:px-8">
        <header className="space-y-4">
          <Link
            to="/"
            className="inline-flex items-center gap-2 text-sm font-semibold text-blue-300/80 transition-colors hover:text-cyan-300"
          >
            <span aria-hidden="true">←</span> Back to Aglit
          </Link>
          <h1 className="text-4xl font-semibold tracking-tight text-white sm:text-5xl">
            Aglit Blog
          </h1>
          <p className="max-w-3xl text-lg text-blue-200/80">
            Practical guides on secure computer agents, automation guardrails, and how to let your
            computer work for you without losing control.
          </p>
        </header>

        <main className="space-y-8">
          <section
            className="rounded-2xl border border-blue-400/20 bg-slate-900/50 p-6"
            data-analytics-section="blog_topics"
          >
            <h2 className="text-2xl font-semibold text-white">Topic Clusters</h2>
            <p className="mt-2 max-w-3xl text-sm text-blue-200/80">
              Explore grouped guides by intent so teams can go deeper on the exact automation
              security problem they are solving.
            </p>
            <div className="mt-5 grid gap-3 sm:grid-cols-3">
              {BLOG_TOPICS.map(topic => (
                <Link
                  key={topic.slug}
                  to={`/blog/topic/${topic.slug}`}
                  className="rounded-xl border border-blue-300/20 bg-slate-900/60 p-4 transition-colors hover:border-cyan-300/40 hover:bg-slate-800/60"
                >
                  <h3 className="text-sm font-semibold text-cyan-200">{topic.title}</h3>
                  <p className="mt-2 text-sm text-blue-200/80">{topic.summary}</p>
                </Link>
              ))}
            </div>
          </section>

          <section className="grid gap-5" data-analytics-section="blog_articles">
            {BLOG_POSTS.map(post => (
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
                  <Link to={`/blog/${post.slug}`} className="hover:text-cyan-200 transition-colors">
                    {post.title}
                  </Link>
                </h2>
                <p className="mt-3 text-blue-200/80">{post.summary}</p>
                <Link
                  to={`/blog/${post.slug}`}
                  className="mt-5 inline-flex items-center gap-2 text-sm font-semibold text-cyan-300 hover:text-cyan-200"
                >
                  Read article <span aria-hidden="true">→</span>
                </Link>
              </article>
            ))}
          </section>
        </main>
      </div>
    </div>
  );
}
