import React from 'react';
import { HeroBanner } from '@aglit-ai/shared-ui';
import { DownloadSection } from '../components/DownloadSection';

export function HomePage() {
  const handleGetStarted = () => {
    // Scroll to download section
    const downloadSection = document.querySelector('[data-download-section]');
    downloadSection?.scrollIntoView({ behavior: 'smooth' });
  };

  const handleLearnMore = () => {
    // In a real app, this might open documentation or feature overview
    window.open('https://docs.aglit.ai', '_blank');
  };

  return (
    <div className="relative flex h-full flex-col overflow-hidden">
      {/* Soft background glow */}
      <div className="absolute inset-0 -z-10 bg-gradient-to-br from-sky-50 via-white to-slate-100" />
      <div className="absolute inset-y-0 right-0 -z-10 w-2/3 bg-[radial-gradient(circle_at_top,_rgba(56,189,248,0.45),_transparent_55%)]" />
      <div className="absolute inset-y-0 left-0 -z-10 w-1/2 bg-[radial-gradient(circle_at_bottom,_rgba(37,99,235,0.35),_transparent_60%)]" />

      <div className="relative z-10 mx-auto flex h-full w-full max-w-6xl flex-col justify-center gap-6 p-6 sm:px-10 lg:px-16">
        <HeroBanner
          title="Aglit AI"
          subtitle="Always on. Always for you."
          description="Transform your computer into an agent that does whatever you want, whenever you want, and wherever you are. Download now to get started with AI-powered automation."
        >
          <button
            type="button"
            onClick={handleGetStarted}
            className="inline-flex items-center gap-2 rounded-md px-4 py-2 text-sm font-medium shadow-sm transition accent-button"
          >
            Get Started
            <span aria-hidden className="text-white">
              →
            </span>
          </button>
          <button
            type="button"
            onClick={handleLearnMore}
            className="inline-flex items-center gap-2 rounded-md border border-neutral-200 px-4 py-2 text-sm font-medium text-neutral-700 shadow-sm transition hover:border-neutral-300 hover:text-neutral-900"
          >
            Learn More
            <span aria-hidden className="text-neutral-500">
              →
            </span>
          </button>
        </HeroBanner>

        <div data-download-section>
          <DownloadSection />
        </div>
      </div>
    </div>
  );
}