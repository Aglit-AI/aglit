import { useEffect, useMemo, useState } from 'react';

import type { HomePersonalization } from '@aglit-ai/types';

import { resolveSessionAssetSrc } from '../../../utils/sessionAssetUtils';
import { SecureImage, SecureVideo } from '../../shared/SecureMedia';

interface HomePersonalizationPanelProps {
  agentId: string;
  sessionId?: string | null;
  compact?: boolean;
  personalizationRunning?: boolean;
  onPersonalizationChange?: (personalization: HomePersonalization | null) => void;
  personalization?: HomePersonalization | null;
}

const BACKGROUND_ROTATE_INTERVAL_MS = 22000;
const BACKGROUND_FADE_DURATION_MS = 900;

type ResolvedBackgroundLayer = {
  key: string;
  assetUrl: string;
  mediaType: 'image' | 'video';
};

const toResolvedAssetUrl = (raw?: string | null): string | null => {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return null;
  }
  const trimmed = raw.trim();
  return resolveSessionAssetSrc([trimmed]) ?? trimmed;
};

export function HomePersonalizationPanel({ personalization }: HomePersonalizationPanelProps) {
  const [activeBackgroundIndex, setActiveBackgroundIndex] = useState(0);
  const [currentBackgroundLayer, setCurrentBackgroundLayer] =
    useState<ResolvedBackgroundLayer | null>(null);
  const [previousBackgroundLayer, setPreviousBackgroundLayer] =
    useState<ResolvedBackgroundLayer | null>(null);
  const [currentBackgroundVisible, setCurrentBackgroundVisible] = useState(true);

  const backgroundItems = useMemo(() => {
    const candidates = personalization?.backgrounds ?? [];
    return candidates.filter(item => Boolean(toResolvedAssetUrl(item.assetUrl)));
  }, [personalization?.backgrounds]);
  const activeBackground = backgroundItems[activeBackgroundIndex] ?? null;

  const backgroundAssetUrl = useMemo(
    () => toResolvedAssetUrl(activeBackground?.assetUrl),
    [activeBackground?.assetUrl]
  );
  const resolvedActiveBackground = useMemo<ResolvedBackgroundLayer | null>(() => {
    if (!backgroundAssetUrl || !activeBackground) {
      return null;
    }
    return {
      key: `${activeBackground.mediaType}:${backgroundAssetUrl}`,
      assetUrl: backgroundAssetUrl,
      mediaType: activeBackground.mediaType,
    };
  }, [activeBackground, backgroundAssetUrl]);

  useEffect(() => {
    if (backgroundItems.length === 0) {
      setActiveBackgroundIndex(0);
      return;
    }
    setActiveBackgroundIndex(current => (current < backgroundItems.length ? current : 0));
  }, [backgroundItems.length]);

  useEffect(() => {
    if (backgroundItems.length <= 1) {
      return;
    }
    const timer = window.setInterval(() => {
      setActiveBackgroundIndex(current => (current + 1) % backgroundItems.length);
    }, BACKGROUND_ROTATE_INTERVAL_MS);
    return () => {
      window.clearInterval(timer);
    };
  }, [backgroundItems.length]);

  useEffect(() => {
    if (!resolvedActiveBackground) {
      setCurrentBackgroundLayer(null);
      setPreviousBackgroundLayer(null);
      setCurrentBackgroundVisible(true);
      return;
    }

    if (!currentBackgroundLayer) {
      setCurrentBackgroundLayer(resolvedActiveBackground);
      setPreviousBackgroundLayer(null);
      setCurrentBackgroundVisible(true);
      return;
    }

    if (currentBackgroundLayer.key === resolvedActiveBackground.key) {
      return;
    }

    setPreviousBackgroundLayer(currentBackgroundLayer);
    setCurrentBackgroundLayer(resolvedActiveBackground);
    setCurrentBackgroundVisible(false);

    const revealTimer = window.setTimeout(() => {
      setCurrentBackgroundVisible(true);
    }, 24);
    const cleanupTimer = window.setTimeout(() => {
      setPreviousBackgroundLayer(null);
    }, BACKGROUND_FADE_DURATION_MS);

    return () => {
      window.clearTimeout(revealTimer);
      window.clearTimeout(cleanupTimer);
    };
  }, [currentBackgroundLayer, resolvedActiveBackground]);

  if (!currentBackgroundLayer) {
    return null;
  }

  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]">
      {previousBackgroundLayer ? (
        <div
          className="absolute inset-0 transition-opacity ease-out"
          style={{
            opacity: currentBackgroundVisible ? 0 : 1,
            transitionDuration: `${BACKGROUND_FADE_DURATION_MS}ms`,
          }}
        >
          {previousBackgroundLayer.mediaType === 'video' ? (
            <SecureVideo
              src={previousBackgroundLayer.assetUrl}
              className="h-full w-full object-cover opacity-24"
              muted
              autoPlay
              loop
              playsInline
            />
          ) : (
            <SecureImage
              src={previousBackgroundLayer.assetUrl}
              className="h-full w-full object-cover opacity-20"
              alt=""
            />
          )}
        </div>
      ) : null}
      <div
        className="absolute inset-0 transition-opacity ease-out"
        style={{
          opacity: currentBackgroundVisible ? 1 : 0,
          transitionDuration: `${BACKGROUND_FADE_DURATION_MS}ms`,
        }}
      >
        {currentBackgroundLayer.mediaType === 'video' ? (
          <SecureVideo
            src={currentBackgroundLayer.assetUrl}
            className="h-full w-full object-cover opacity-26"
            muted
            autoPlay
            loop
            playsInline
          />
        ) : (
          <SecureImage
            src={currentBackgroundLayer.assetUrl}
            className="h-full w-full object-cover opacity-20"
            alt=""
          />
        )}
      </div>
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_right,rgba(251,191,36,0.12),transparent_32%),linear-gradient(180deg,rgba(15,23,42,0.15),rgba(15,23,42,0.72))]" />
    </div>
  );
}
