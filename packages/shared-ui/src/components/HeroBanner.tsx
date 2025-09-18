import React from 'react';

interface HeroBannerProps {
  title: string;
  subtitle: string;
  description: string;
  children?: React.ReactNode;
}

export function HeroBanner({ title, subtitle, description, children }: HeroBannerProps) {
  return (
    <section className="relative flex-none overflow-hidden rounded-3xl border border-neutral-200/60 bg-white/80 p-6 shadow-[0_35px_60px_-25px_rgba(15,23,42,0.35)] backdrop-blur-sm sm:p-8 glass-card">
      <span
        className="pointer-events-none absolute -top-24 right-12 h-56 w-56 rounded-full bg-sky-200/60 blur-3xl"
        aria-hidden
      />
      <span
        className="pointer-events-none absolute -bottom-28 left-16 h-64 w-64 rounded-full bg-indigo-200/55 blur-3xl"
        aria-hidden
      />
      <div className="relative grid gap-6 lg:items-center">
        <div className="space-y-6">
          <div className="space-y-3">
            <div className="inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs uppercase tracking-[0.3em] accent-chip">
              {title}
            </div>
            <h1 className="text-2xl font-semibold text-neutral-900 sm:text-3xl">
              <span className="block accent-gradient-text">{subtitle}</span>
            </h1>
            <p className="text-sm text-neutral-600 sm:text-base">
              {description}
            </p>
          </div>
          {children && (
            <div className="flex flex-wrap items-center gap-3">
              {children}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}