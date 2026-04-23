import { useCallback, useState } from 'react';

import { Download, Loader2 } from 'lucide-react';

import analyticsService from '../../analytics';
import {
  type DesktopPlatform,
  findReleaseAsset,
  getDesktopReleaseTargetFor,
} from '../../utils/desktopRelease';

type RemoteDesktopDownloadActionsProps = {
  className?: string;
  layout?: 'fixed' | 'inline';
  surface: string;
};

const OPEN_WINDOW_FEATURES = 'noopener,noreferrer';

const openExternalUrl = (url: string): void => {
  if (typeof window === 'undefined') {
    return;
  }
  window.open(url, '_blank', OPEN_WINDOW_FEATURES);
};

const resolveDesktopDownloadUrl = async (platform: DesktopPlatform): Promise<string> => {
  const { releaseApiUrl, releasePageUrl, assetExtensions } = getDesktopReleaseTargetFor(platform);

  try {
    const response = await fetch(releaseApiUrl);
    const release = await response.json();
    const asset = findReleaseAsset(release, assetExtensions);
    if (asset?.browser_download_url) {
      return asset.browser_download_url;
    }
  } catch (error) {
    console.warn('[RemoteDesktopDownloadActions] Failed to resolve release asset:', {
      platform,
      error,
    });
  }

  return releasePageUrl;
};

export function RemoteDesktopDownloadActions({
  className = '',
  layout = 'fixed',
  surface,
}: RemoteDesktopDownloadActionsProps) {
  const [loadingPlatform, setLoadingPlatform] = useState<DesktopPlatform | null>(null);

  const handleDownload = useCallback(
    async (platform: DesktopPlatform) => {
      setLoadingPlatform(platform);
      analyticsService.trackEvent('download_click', {
        platform,
        surface,
        asset_type: 'desktop_app',
      });

      try {
        const url = await resolveDesktopDownloadUrl(platform);
        openExternalUrl(url);
      } finally {
        setLoadingPlatform(current => (current === platform ? null : current));
      }
    },
    [surface]
  );

  const buttonClassName =
    'inline-flex h-7 min-w-0 items-center justify-center gap-1.5 rounded-md px-2.5 text-[10px] font-semibold whitespace-nowrap text-white transition-all disabled:cursor-not-allowed disabled:opacity-70';
  const wrapperClassName =
    layout === 'inline'
      ? `flex max-w-full items-center gap-1.5 ${className}`.trim()
      : `pointer-events-none fixed right-4 top-4 z-40 hidden justify-end sm:flex ${className}`.trim();
  const containerClassName =
    layout === 'inline'
      ? 'flex max-w-full flex-nowrap items-center gap-1.5 overflow-hidden'
      : 'pointer-events-auto flex flex-wrap items-center justify-end gap-2';
  const buttonStyle = {
    border: '1px solid rgb(var(--aglit-theme-primary-rgb, 196 203 212) / 0.24)',
    background:
      'linear-gradient(135deg, rgb(var(--aglit-theme-primary-rgb, 196 203 212) / 0.24), rgb(var(--aglit-theme-secondary-rgb, 126 134 146) / 0.16))',
    boxShadow: '0 8px 24px rgb(var(--aglit-theme-primary-rgb, 196 203 212) / 0.12)',
  };

  return (
    <div className={wrapperClassName}>
      <div className={containerClassName}>
        <button
          type="button"
          onClick={() => {
            void handleDownload('mac');
          }}
          disabled={loadingPlatform !== null}
          className={buttonClassName}
          style={buttonStyle}
        >
          {loadingPlatform === 'mac' ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Download className="h-3.5 w-3.5" />
          )}
          Mac Download
        </button>
        <button
          type="button"
          onClick={() => {
            void handleDownload('win');
          }}
          disabled={loadingPlatform !== null}
          className={buttonClassName}
          style={buttonStyle}
        >
          {loadingPlatform === 'win' ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Download className="h-3.5 w-3.5" />
          )}
          Windows Download
        </button>
      </div>
    </div>
  );
}
