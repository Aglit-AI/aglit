import { type MouseEvent, type ReactNode, memo, useEffect, useState } from 'react';
import { type Root, createRoot } from 'react-dom/client';

import { Fullscreen, Maximize2, Play } from 'lucide-react';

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

const MediaAssetDialog = memo(function MediaAssetDialog({
  isOpen,
  onClose,
  src,
  kind,
  title,
}: {
  isOpen: boolean;
  onClose: () => void;
  src: string | undefined;
  kind: MediaAssetKind;
  title: string;
}) {
  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={title}
      showHeaderIcon={false}
      maxWidth="7xl"
      className="h-[96vh] !max-w-[96vw]"
      contentClassName="flex min-h-0 items-center justify-center bg-black p-2 sm:p-3"
      contentScrollable={false}
      fullScreenOnCompact
      zIndex={100030}
    >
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
            loading="eager"
            showRetry
            className="h-full max-h-full w-full max-w-full object-contain"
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
    />
  );
});

export interface ExpandableSecureImageProps extends SecureImageProps {
  dialogTitle?: string;
  containerClassName?: string;
  /** Primary action for a saved native target. */
  onActivate?: () => void;
}

export const ExpandableSecureImage = memo(function ExpandableSecureImage({
  src,
  alt,
  dialogTitle,
  className,
  containerClassName,
  onActivate,
  ...props
}: ExpandableSecureImageProps) {
  const title = dialogTitle || alt || 'Image';

  const image = (
    <button
      type="button"
      data-prevent-assistant-dialog
      data-expandable-image
      className={`group relative block max-w-full ${onActivate ? 'cursor-pointer' : 'cursor-zoom-in'} overflow-hidden rounded-lg text-left ${containerClassName ?? ''}`}
      onClick={event => {
        event.preventDefault();
        event.stopPropagation();
        if (onActivate) onActivate();
        else openExpandableMediaDialog({ src, kind: 'image', title });
      }}
      aria-label={onActivate ? `Focus saved target: ${title}` : `Open ${title} in full screen`}
    >
      <SecureImage
        src={src}
        alt={alt}
        className={className}
        fallback={<span className="block min-h-[160px] w-full bg-slate-950" aria-hidden="true" />}
        {...props}
      />
      {!onActivate && <span className="pointer-events-none absolute right-2 top-2 rounded-md bg-black/65 p-1.5 text-white opacity-0 shadow transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
        <Maximize2 size={15} />
      </span>}
    </button>
  );
  if (!onActivate) return image;
  return (
    <span className="group relative block h-full w-full [&>button:first-child]:h-full [&>button:first-child]:w-full">
      {image}
      <span className="absolute right-2 top-2 flex gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100">
        <button
          type="button"
          data-prevent-assistant-dialog
          className="rounded-md bg-black/65 p-1.5 text-white shadow hover:bg-black/85 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400"
          aria-label={`Expand preview: ${title}`}
          title="Expand preview"
          onClick={event => {
            event.preventDefault();
            event.stopPropagation();
            openExpandableMediaDialog({ src, kind: 'image', title });
          }}
        >
          <Maximize2 size={15} />
        </button>
        <button
          type="button"
          data-prevent-assistant-dialog
          className="rounded-md bg-black/65 p-1.5 text-white shadow hover:bg-black/85 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400"
          aria-label={`Focus app and fullscreen device: ${title}`}
          title="Focus app and fullscreen device"
          onClick={event => {
            event.preventDefault();
            event.stopPropagation();
            onActivate();
          }}
        >
          <Fullscreen size={15} />
        </button>
      </span>
    </span>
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
