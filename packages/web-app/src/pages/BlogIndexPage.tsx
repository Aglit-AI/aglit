import { useEffect } from 'react';
import { Link } from 'react-router-dom';

import { BLOG_POSTS } from '../content/blogPosts';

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

        <main className="grid gap-5">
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
        </main>
      </div>
    </div>
  );
}
