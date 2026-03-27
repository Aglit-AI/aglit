import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';

import { useState } from 'react';

import type { HomeBackgroundPersonalization } from '@aglit-ai/types';
import { Image as ImageIcon, MapPin, Sparkles } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

import { SecureImage, SecureVideo } from '../../shared/SecureMedia';

const toResolvedAssetUrl = (raw?: string | null): string | null => {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return null;
  }
  const trimmed = raw.trim();
  return resolveSessionAssetSrc([trimmed]) ?? trimmed;
};

const truncatePrompt = (prompt?: string, maxLength = 120): string | null => {
  if (typeof prompt !== 'string') {
    return null;
  }
  const normalized = prompt.replace(/\s+/g, ' ').trim();
  if (!normalized) {
    return null;
  }
  if (normalized.length <= maxLength) {
    return normalized;
  }
  return `${normalized.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
};

const getPromptClampClassName = (promptLines: 1 | 2 | 3): string => {
  switch (promptLines) {
    case 2:
      return 'line-clamp-2';
    case 3:
      return 'line-clamp-3';
    case 1:
    default:
      return 'line-clamp-1';
  }
};

export const sanitizeDisplayLocationLabel = (value?: string | null): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (!normalized) {
    return null;
  }
  if (
    /[\\/]/.test(normalized) ||
    /^[A-Za-z]:/.test(normalized) ||
    /icloud|packages|thumbshigh|thumbslow|localcache|appdata|onedrive/i.test(normalized) ||
    /_[a-z0-9]{8,}/i.test(normalized)
  ) {
    return null;
  }
  const digitCount = (normalized.match(/\d/g) || []).length;
  if (digitCount >= 6 || normalized.length > 48) {
    return null;
  }
  return normalized;
};

export function HomeBackgroundLocationBadge({
  background,
  className,
}: {
  background?: HomeBackgroundPersonalization | null;
  className?: string;
}) {
  const locationLabel = sanitizeDisplayLocationLabel(background?.locationLabel);
  if (!locationLabel) {
    return null;
  }

  return (
    <div
      className={`pointer-events-none inline-flex items-center gap-1.5 rounded-full border border-white/12 bg-slate-950/84 px-3 py-1.5 text-[11px] font-medium text-slate-100 shadow-[0_16px_32px_-22px_rgba(0,0,0,0.88)] backdrop-blur-xl ${className ?? ''}`.trim()}
    >
      <MapPin className="h-3.5 w-3.5 text-sky-300" />
      <span className="max-w-[220px] truncate">{locationLabel}</span>
    </div>
  );
}

export function HomeBackgroundDetails({
  background,
}: {
  background?: HomeBackgroundPersonalization | null;
}) {
  const prompt = truncatePrompt(background?.prompt);
  const originalPhotoAssetUrl = toResolvedAssetUrl(
    background?.originalPhotoAssetUrl || background?.originalPhotoFilePath
  );
  const [originalPhotoFailed, setOriginalPhotoFailed] = useState(false);
  const hasDetails = Boolean(prompt || (originalPhotoAssetUrl && !originalPhotoFailed));

  if (!hasDetails) {
    return null;
  }

  return (
    <div className="space-y-3">
      {prompt ? (
        <div className="rounded-[22px] border border-slate-800/85 bg-slate-950 px-4 py-4">
          <div className="mb-2 inline-flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-[0.16em] text-sky-300/90">
            <Sparkles className="h-3.5 w-3.5" />
            <span>Generation Prompt</span>
          </div>
          <p className="text-[12px] leading-5 text-slate-200">{prompt}</p>
        </div>
      ) : null}

      {originalPhotoAssetUrl && !originalPhotoFailed ? (
        <div className="rounded-[22px] border border-slate-800/85 bg-slate-950 px-4 py-4">
          <div className="mb-3 inline-flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-[0.16em] text-slate-300/90">
            <ImageIcon className="h-3.5 w-3.5" />
            <span>Original Photo</span>
          </div>
          <div className="overflow-hidden rounded-[18px] border border-slate-800/85 bg-slate-900/90">
            <SecureImage
              src={originalPhotoAssetUrl}
              className="h-32 w-full object-cover"
              alt="Original photo"
              onError={() => setOriginalPhotoFailed(true)}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function HomeBackgroundOverlayCard({
  background,
  className,
  multilinePrompt = false,
  leadingIcon: LeadingIcon,
  promptLines = 1,
  useGlassStyle = false,
}: {
  background?: HomeBackgroundPersonalization | null;
  className?: string;
  multilinePrompt?: boolean;
  leadingIcon?: LucideIcon;
  promptLines?: 1 | 2 | 3;
  useGlassStyle?: boolean;
}) {
  const prompt = truncatePrompt(background?.prompt, 92);
  const locationLabel = sanitizeDisplayLocationLabel(background?.locationLabel);
  const previewAssetUrl =
    toResolvedAssetUrl(background?.assetUrl) || toResolvedAssetUrl(background?.thumbnailAssetUrl);
  const overlayBackdropAssetUrl = previewAssetUrl;
  const isVideoPreview = background?.mediaType === 'video';
  const [previewFailed, setPreviewFailed] = useState(false);

  if (!prompt && !locationLabel && !previewAssetUrl) {
    return null;
  }

  return (
    <div
      className={`pointer-events-none relative flex max-w-[208px] items-center gap-2 overflow-hidden rounded-[16px] p-1.5 text-slate-100 ${
        useGlassStyle
          ? 'bg-white/[0.10] shadow-[0_24px_60px_-34px_rgba(0,0,0,0.88)] backdrop-blur-[22px]'
          : 'bg-slate-950/86 shadow-[0_20px_48px_-28px_rgba(0,0,0,0.88)] backdrop-blur-xl'
      } ${className ?? ''}`.trim()}
    >
      {overlayBackdropAssetUrl && !previewFailed ? (
        <>
          <div className="absolute inset-0">
            {isVideoPreview ? (
              <SecureVideo
                src={overlayBackdropAssetUrl}
                className="h-full w-full scale-110 object-cover opacity-42 blur-xl"
                muted
                autoPlay
                loop
                playsInline
                onError={() => setPreviewFailed(true)}
              />
            ) : (
              <SecureImage
                src={overlayBackdropAssetUrl}
                className="h-full w-full scale-110 object-cover opacity-42 blur-xl"
                alt=""
                onError={() => setPreviewFailed(true)}
              />
            )}
          </div>
          <div
            className={`absolute inset-0 ${
              useGlassStyle
                ? 'bg-[radial-gradient(circle_at_top_left,rgba(255,255,255,0.14),transparent_34%),linear-gradient(135deg,rgba(2,6,23,0.22),rgba(2,6,23,0.56))]'
                : 'bg-[linear-gradient(135deg,rgba(2,6,23,0.42),rgba(2,6,23,0.82))]'
            }`}
          />
        </>
      ) : null}

      {previewAssetUrl && !previewFailed ? (
        <div className="relative z-10 h-9 w-9 shrink-0 overflow-hidden rounded-[10px] bg-slate-900/80 shadow-[0_12px_24px_-18px_rgba(15,23,42,0.95)]">
          {isVideoPreview ? (
            <SecureVideo
              src={previewAssetUrl}
              className="h-full w-full object-cover"
              muted
              autoPlay
              loop
              playsInline
              onError={() => setPreviewFailed(true)}
            />
          ) : (
            <SecureImage
              src={previewAssetUrl}
              className="h-full w-full object-cover"
              alt="Background preview"
              onError={() => setPreviewFailed(true)}
            />
          )}
        </div>
      ) : null}

      <div className="relative z-10 min-w-0 flex-1">
        {prompt ? (
          <div className={`flex min-w-0 items-start gap-1.5 ${multilinePrompt ? '' : 'truncate'}`}>
            {LeadingIcon ? (
              <LeadingIcon className="mt-0.5 h-3 w-3 shrink-0 text-slate-100" />
            ) : null}
            <p
              className={`min-w-0 text-[10px] font-medium leading-4 text-slate-100 ${
                multilinePrompt
                  ? `${getPromptClampClassName(promptLines)} whitespace-normal break-words`
                  : 'truncate'
              }`}
            >
              {prompt}
            </p>
          </div>
        ) : null}
        {locationLabel ? (
          <div className="mt-0.5 inline-flex max-w-full items-center gap-1 text-[10px] text-sky-100/90">
            <MapPin className="h-3 w-3 shrink-0 text-sky-200" />
            <span className="truncate">{locationLabel}</span>
          </div>
        ) : null}
      </div>
    </div>
  );
}
