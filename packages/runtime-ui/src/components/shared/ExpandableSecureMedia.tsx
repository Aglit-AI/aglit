import { type MouseEvent, type ReactNode, memo, useEffect, useRef, useState } from 'react';
import { type Root, createRoot } from 'react-dom/client';

import { Focus, Loader2, Maximize2, Play } from 'lucide-react';

import { Dialog } from '../Dialog';
import {
  SecureImage,
  type SecureImageProps,
  SecureVideo,
  type SecureVideoProps,
} from './SecureMedia';

type MediaAssetKind = 'image' | 'video';

type OpenMediaDialogState = {
  src: string | undefined;
  kind: MediaAssetKind;
  title: string;
  onFocus?: () => void | Promise<void>;
  closeOnImageClick?: boolean;
} | null;

const OPEN_MEDIA_HOST_ID = 'aglit-expandable-media-dialog-host';
const openMediaListeners = new Set<(state: OpenMediaDialogState) => void>();
let openMedia: OpenMediaDialogState = null;
let openMediaHostRoot: Root | null = null;

const publishOpenMedia = (state: OpenMediaDialogState): void => {
  openMedia = state;
  openMediaListeners.forEach(listener => listener(state));
};

export const openExpandableMediaDialog = (state: Exclude<OpenMediaDialogState, null>): void => {
  ensureExpandableMediaDialogHost();
  publishOpenMedia(state);
};

export const closeExpandableMediaDialog = (): void => {
  publishOpenMedia(null);
};

function ensureExpandableMediaDialogHost(): void {
  if (typeof document === 'undefined' || openMediaHostRoot) {
    return;
  }
  const existing = document.getElementById(OPEN_MEDIA_HOST_ID);
  const node = existing ?? document.createElement('div');
  if (!existing) {
    node.id = OPEN_MEDIA_HOST_ID;
    document.body.appendChild(node);
  }
  openMediaHostRoot = createRoot(node);
  openMediaHostRoot.render(<ExpandableMediaDialogHost />);
}

export const MediaAssetDialog = memo(function MediaAssetDialog({
  isOpen,
  onClose,
  src,
  kind,
  title,
  onFocus,
  closeOnImageClick = false,
}: {
  isOpen: boolean;
  onClose: () => void;
  src: string | undefined;
  kind: MediaAssetKind;
  title: string;
  onFocus?: () => void | Promise<void>;
  closeOnImageClick?: boolean;
}) {
  const [focusing, setFocusing] = useState(false);
  const [focusError, setFocusError] = useState<string | null>(null);
  useEffect(() => {
    setFocusError(null);
  }, [src, isOpen]);
  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={title}
      headerExtra={onFocus ? (
          <button type="button" disabled={focusing}
            className="inline-flex shrink-0 items-center gap-2 rounded-lg border border-[var(--aglit-line-soft)] px-3 py-2 text-sm disabled:opacity-50"
            onClick={async () => {
              setFocusing(true);
              setFocusError(null);
              try { await onFocus(); onClose(); }
              catch { setFocusError('Unable to focus this target. It may have closed.'); }
              finally { setFocusing(false); }
            }}>
            {focusing ? <Loader2 size={15} className="animate-spin" /> : <Focus size={15} />}
            Focus
          </button>
      ) : undefined}
      showHeaderIcon={false}
      maxWidth="7xl"
      className="data-[dialog-layout=modal]:h-[96vh] data-[dialog-layout=modal]:!max-w-[96vw]"
      contentClassName={kind === 'image'
        ? 'min-h-0 min-w-0 overflow-auto bg-[var(--aglit-color-surface)] p-2 sm:p-3'
        : 'flex min-h-0 items-center justify-center bg-[var(--aglit-color-surface)] p-2 sm:p-3'}
      contentScrollable={kind === 'image'}
      zIndex={100030}
    >
      {focusError ? <p role="alert" className="absolute bottom-4 z-10 rounded-lg bg-black/80 px-3 py-2 text-sm text-white">{focusError}</p> : null}
      {isOpen ? (
        kind === 'video' ? (
          <SecureVideo
            src={src}
            controls
            autoPlay
            playsInline
            preload="auto"
            className="h-full max-h-full w-full max-w-full object-contain"
            fallback={
              <span className="flex min-h-36 w-full items-center justify-center text-sm text-white/80">
                Loading video
              </span>
            }
          />
        ) : (
          <SecureImage
            src={src}
            alt={title}
            onClick={closeOnImageClick ? onClose : undefined}
            loading="eager"
            showRetry
            className="block h-auto w-auto max-w-none"
          />
        )
      ) : null}
    </Dialog>
  );
});

export const ExpandableMediaDialogHost = memo(function ExpandableMediaDialogHost() {
  const [state, setState] = useState<OpenMediaDialogState>(openMedia);
  useEffect(() => {
    openMediaListeners.add(setState);
    setState(openMedia);
    return () => {
      openMediaListeners.delete(setState);
    };
  }, []);
  return (
    <MediaAssetDialog
      isOpen={Boolean(state)}
      onClose={closeExpandableMediaDialog}
      src={state?.src}
      kind={state?.kind ?? 'image'}
      title={state?.title ?? ''}
      onFocus={state?.onFocus}
      closeOnImageClick={state?.closeOnImageClick}
    />
  );
});

export const compactImageCardClassName = 'h-[3.375rem] w-20 shrink-0 border border-[var(--aglit-line-soft)]';
export const compactImageCropClassName = 'block h-full w-full object-cover object-top';

export interface ExpandableSecureImageProps extends SecureImageProps {
  dialogTitle?: string;
  containerClassName?: string;
  /** Terminal output remains readable; its bounded thumbnail clips excess rows. */
  thumbnailMode?: 'contain' | 'terminal' | 'card' | 'card-contain';
  /** Return true when a live target owner handled the thumbnail click. */
  onOpen?: () => boolean;
  /** Optional focus action in the enlarged preview dialog. */
  onActivate?: () => void | Promise<void>;
}

export const ExpandableSecureImage = memo(function ExpandableSecureImage({
  src,
  alt,
  dialogTitle,
  className,
  containerClassName,
  thumbnailMode = 'contain',
  onOpen,
  onActivate,
  loading = 'lazy',
  fallback = <span className={thumbnailMode === 'card' || thumbnailMode === 'card-contain' ? 'block h-full w-full bg-slate-950' : 'block min-h-[160px] w-full bg-slate-950'} aria-hidden="true" />,
  ...props
}: ExpandableSecureImageProps) {
  const title = dialogTitle || alt || 'Image';
  const compact = thumbnailMode === 'card' || thumbnailMode === 'card-contain';
  const thumbnailClassName = compact ? compactImageCardClassName : thumbnailMode === 'terminal' ? 'max-h-[120px]' : '';
  const imageClassName = thumbnailMode === 'card-contain' ? 'block h-full w-full object-contain'
    : compact ? compactImageCropClassName : thumbnailMode === 'terminal' ? 'block h-auto w-full max-w-full' : className;
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [nearViewport, setNearViewport] = useState(() => typeof IntersectionObserver === 'undefined');
  const shouldLoad = loading === 'eager' || nearViewport;

  useEffect(() => {
    const button = buttonRef.current;
    if (shouldLoad || !button || typeof IntersectionObserver === 'undefined') return;

    // SecureImage fetches before <img loading="lazy"> can defer the network request.
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      observer.disconnect();
      setNearViewport(true);
    }, { rootMargin: '100px' });
    observer.observe(button);
    return () => observer.disconnect();
  }, [shouldLoad]);

  return (
    <button
      ref={buttonRef}
      type="button"
      data-prevent-assistant-dialog
      data-expandable-image
      className={`group relative block max-w-full cursor-zoom-in overflow-hidden rounded-lg text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--aglit-color-focus)] ${thumbnailClassName} ${containerClassName ?? ''}`}
      onClick={event => {
        event.preventDefault();
        event.stopPropagation();
        if (!onOpen?.()) openExpandableMediaDialog({ src, kind: 'image', title, onFocus: onActivate });
      }}
      aria-label={`Expand preview: ${title}`}
      aria-haspopup="dialog"
    >
      {shouldLoad ? (
        <SecureImage
          src={src}
          alt={alt}
          className={imageClassName}
          loading={loading}
          fallback={fallback}
          errorFallback={
            <span role="alert" className={`flex w-full items-center justify-center bg-slate-950 text-center text-xs text-slate-300 ${compact ? 'h-full px-1' : 'min-h-24 p-3'}`}>
              {compact ? 'Open to retry' : 'Image could not load. Open preview to retry.'}
            </span>
          }
          {...props}
        />
      ) : fallback}
      <span className="pointer-events-none absolute right-2 top-2 rounded-md bg-black/65 p-1.5 text-white opacity-0 shadow transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
        <Maximize2 size={15} />
      </span>
    </button>
  );
});

export interface ExpandableSecureVideoProps extends SecureVideoProps {
  dialogTitle?: string;
  linkLabel?: ReactNode;
}

export const ExpandableSecureVideo = memo(function ExpandableSecureVideo({
  src,
  dialogTitle = 'Video',
  linkLabel,
  className,
  poster,
  ...videoProps
}: ExpandableSecureVideoProps) {
  const open = (event: MouseEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    openExpandableMediaDialog({ src, kind: 'video', title: dialogTitle });
  };

  return (
    <span
      data-prevent-assistant-dialog
      className="my-2 block max-w-full"
      onClick={event => event.stopPropagation()}
    >
      {linkLabel ? (
        <button
          type="button"
          className="mb-2 rounded-sm px-0.5 py-0.5 text-sky-400 underline decoration-sky-400/50 underline-offset-2 transition-colors hover:text-sky-300 hover:decoration-sky-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70"
          onClick={open}
        >
          {linkLabel}
        </button>
      ) : null}
      <span className="group relative block w-full overflow-hidden rounded-lg bg-black">
        <SecureVideo
          src={src}
          poster={poster}
          controls
          playsInline
          preload="metadata"
          className={className ?? 'max-h-[360px] w-full bg-black'}
          fallback={
            <span className="flex min-h-36 w-full items-center justify-center bg-black">
              <span className="inline-flex items-center gap-2 rounded-full bg-black/70 px-4 py-2 text-sm font-medium text-white shadow-lg">
                <Play size={16} fill="currentColor" />
                Loading video
              </span>
            </span>
          }
          {...videoProps}
        />
        <button
          type="button"
          className="absolute right-2 top-2 rounded-md bg-black/65 p-1.5 text-white opacity-0 shadow transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
          onClick={open}
          aria-label={`Open ${dialogTitle} in full screen and play`}
        >
          <Maximize2 size={15} />
        </button>
      </span>
    </span>
  );
});
