import React, { useEffect, useState } from 'react';
import { Download, Monitor, Smartphone } from 'lucide-react';

interface Platform {
  name: string;
  icon: React.ReactNode;
  downloadUrl: string;
  version: string;
  fileSize: string;
}

export function DownloadSection() {
  const [currentPlatform, setCurrentPlatform] = useState<'mac' | 'windows' | 'unknown'>('unknown');

  useEffect(() => {
    // Detect platform
    const userAgent = navigator.userAgent.toLowerCase();
    if (userAgent.includes('mac')) {
      setCurrentPlatform('mac');
    } else if (userAgent.includes('win')) {
      setCurrentPlatform('windows');
    }
  }, []);

  const platforms: Platform[] = [
    {
      name: 'macOS',
      icon: <Monitor className="w-6 h-6" />,
      downloadUrl: '#', // Replace with actual download URL
      version: 'v0.3.2',
      fileSize: '125 MB'
    },
    {
      name: 'Windows',
      icon: <Smartphone className="w-6 h-6" />,
      downloadUrl: '#', // Replace with actual download URL
      version: 'v0.3.2',
      fileSize: '89 MB'
    }
  ];

  const handleDownload = (platform: Platform) => {
    // In a real app, this would trigger the download
    console.log(`Downloading ${platform.name} version ${platform.version}`);
    window.open(platform.downloadUrl, '_blank');
  };

  return (
    <section className="p-6">
      <h2 className="text-2xl font-semibold text-neutral-900 sm:text-3xl mb-8">
        <span className="block accent-gradient-text">Download Aglit AI</span>
      </h2>

      <div className="grid gap-6 md:grid-cols-2 max-w-4xl">
        {platforms.map((platform) => {
          const isRecommended =
            (currentPlatform === 'mac' && platform.name === 'macOS') ||
            (currentPlatform === 'windows' && platform.name === 'Windows');
          const isComingSoon = platform.name === 'Windows';

          return (
            <div
              key={platform.name}
              className={`
                relative overflow-hidden rounded-3xl p-6 transition-all duration-300 hover:-translate-y-1 hover:shadow-xl
                ${isRecommended
                  ? 'glass-card ring-2 ring-sky-400/50'
                  : 'glass-card'
                }
              `}
            >
              {isRecommended && (
                <div className="absolute top-4 right-4">
                  <span className="accent-chip px-2 py-1 text-xs font-medium">
                    Recommended
                  </span>
                </div>
              )}

              <div className="flex items-start gap-4">
                <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-sky-100 text-sky-600 dark:bg-sky-900/30 dark:text-sky-200">
                  {platform.icon}
                </div>

                <div className="flex-1">
                  <h3 className="text-lg font-semibold text-neutral-900 dark:text-white">
                    {platform.name}
                  </h3>
                  <p className="text-sm text-neutral-600 dark:text-neutral-300 mt-1">
                    Version {platform.version} • {platform.fileSize}
                  </p>

                  <button
                    type="button"
                    onClick={() => {
                      if (!isComingSoon) {
                        handleDownload(platform);
                      }
                    }}
                    disabled={isComingSoon}
                    aria-disabled={isComingSoon}
                    className={`
                      mt-4 inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-all duration-300
                      ${isComingSoon
                        ? 'border border-neutral-200 bg-white text-neutral-500 opacity-70 cursor-not-allowed dark:border-neutral-700 dark:bg-neutral-900/40 dark:text-neutral-400'
                        : isRecommended
                        ? 'accent-button'
                        : 'border border-neutral-200 bg-white text-neutral-700 hover:border-neutral-300 hover:text-neutral-900 dark:border-neutral-700 dark:bg-neutral-900/40 dark:text-neutral-200 dark:hover:border-neutral-600'
                      }
                    `}
                  >
                    <Download className="w-4 h-4" />
                    {isComingSoon ? 'Coming soon' : `Download for ${platform.name}`}
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <div className="mt-8 text-center">
        <p className="text-sm text-neutral-600 dark:text-neutral-300">
          System Requirements: macOS 11.0+ or Windows 10+
        </p>
        <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-2">
          All downloads are code-signed and verified for security
        </p>
      </div>
    </section>
  );
}
