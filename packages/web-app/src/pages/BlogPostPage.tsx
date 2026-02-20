import { useEffect } from 'react';
import { Link, useParams } from 'react-router-dom';

import { BLOG_POSTS_BY_SLUG } from '../content/blogPosts';

export function BlogPostPage(): React.JSX.Element {
  const { slug } = useParams<{ slug: string }>();
  const post = slug ? BLOG_POSTS_BY_SLUG[slug] : undefined;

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
            <span aria-hidden="true">←</span> Back to Blog
          </Link>
          <h1 className="text-4xl font-semibold text-white">Article not found</h1>
          <p className="text-blue-200/80">
            This article may have moved. Browse all posts on the blog index.
          </p>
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
            <span aria-hidden="true">←</span> Back to Blog
          </Link>
          <div className="flex flex-wrap items-center gap-3 text-xs text-blue-200/70">
            <span>{new Date(post.publishedAt).toLocaleDateString()}</span>
            <span>•</span>
            <span>{post.readTime}</span>
          </div>
          <h1 className="text-4xl font-semibold tracking-tight text-white sm:text-5xl">
            {post.title}
          </h1>
          <p className="text-lg text-blue-200/80">{post.summary}</p>
        </header>

        <main className="space-y-8 rounded-3xl border border-blue-400/20 bg-slate-900/60 p-6 shadow-[0_0_60px_rgba(59,130,246,0.12)] backdrop-blur">
          {post.sections.map(section => (
            <section key={section.heading} className="space-y-3">
              <h2 className="text-2xl font-semibold text-white">{section.heading}</h2>
              {section.paragraphs.map(paragraph => (
                <p key={paragraph} className="text-blue-200/80">
                  {paragraph}
                </p>
              ))}
              {section.bullets && section.bullets.length > 0 && (
                <ul className="ml-4 list-disc space-y-2 text-blue-100/85">
                  {section.bullets.map(item => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              )}
            </section>
          ))}
        </main>
      </article>
    </div>
  );
}
