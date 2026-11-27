import { useCallback, useEffect, useState } from 'react';
import type { SessionTodoProof } from '@aglit-ai/types';
import { SecureImage, SecureVideo } from '../shared/SecureMedia';
import { useProofAssetUrl } from '../shared/useProofAssetUrl';
import { MediaAssetDialog, compactImageCardClassName, compactImageCropClassName } from '../shared/ExpandableSecureMedia';

function ProofLoadError({ onFailure }: { onFailure: () => void }) {
  useEffect(onFailure, [onFailure]);
  return <span role="status">Proof unavailable</span>;
}

/** The same single row of thumbnails appear in notification, chat and task reviews. */
export function CompletionProofGallery({ proofs, deviceId, employeeId }: { proofs: SessionTodoProof[]; deviceId?: string | null; employeeId?: string | null }) {
  return <div data-swipe-ignore aria-label="Completion proofs" className="my-1 flex min-w-0 max-w-full gap-1.5 overflow-x-auto overflow-y-hidden overscroll-x-contain [scrollbar-width:thin] [scrollbar-color:transparent_transparent] hover:[scrollbar-color:var(--aglit-color-secondary)_transparent] focus-within:[scrollbar-color:var(--aglit-color-secondary)_transparent]">
    {proofs.map(proof => <InlineCompletionProof key={proof.id || proof.assetUri} proof={proof} deviceId={deviceId} employeeId={employeeId} />)}
  </div>;
}

export function InlineCompletionProof({ proof, deviceId, employeeId }: { proof: SessionTodoProof; deviceId?: string | null; employeeId?: string | null }) {
  const [retry, setRetry] = useState(0);
  const asset = proof.assetUri;
  const { uri, failed } = useProofAssetUrl(asset, { deviceId, employeeId }, retry);
  if (!asset || !/^\/session-assets\/[^\s<>]+$/.test(asset)) return null;
  return <CompletionProofThumbnail proof={proof} src={uri} failed={failed} onRetry={() => setRetry(value => value + 1)} />;
}

/** Presentation stays identical across review cards and messages, at every width. */
export function CompletionProofThumbnail({ proof, src: uri, failed, onRetry }: {
  proof: SessionTodoProof; src?: string; failed?: boolean; onRetry(): void;
}) {
  const [mediaFailed, setMediaFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const failMedia = useCallback(() => setMediaFailed(true), []);
  useEffect(() => setMediaFailed(false), [uri]);
  const asset = proof.assetUri ?? '';
  const title = proof.description || 'Completion proof';
  const video = proof.mimeType?.startsWith('video/') || /\.(?:mp4|webm|mov)(?:[?#]|$)/i.test(asset);
  const unavailable = failed || mediaFailed;
  return <div data-swipe-ignore className={`overflow-hidden rounded-lg ${compactImageCardClassName}`}>
    {unavailable ? <button type="button" className="h-full w-full text-xs"
      aria-label={`Retry unavailable proof: ${title}`} title={`Proof unavailable. Retry: ${title}`}
      onClick={() => { setMediaFailed(false); onRetry(); }}>Retry</button>
      : !uri ? <span role="status" className="grid h-full place-items-center text-xs">Loading…</span> : <>
      <button type="button" aria-label={`Enlarge proof: ${title}`} aria-haspopup="dialog" title={title}
        className="block h-full w-full cursor-zoom-in rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--aglit-color-focus)]"
        onClick={() => setExpanded(true)}>
        {video ? <SecureVideo src={uri} onError={failMedia} muted playsInline preload="metadata" className="pointer-events-none block h-full w-full object-contain" /> :
          <SecureImage src={uri} alt={title} className={compactImageCropClassName} errorFallback={<ProofLoadError onFailure={failMedia} />} />}
      </button>
      {expanded && <MediaAssetDialog isOpen onClose={() => setExpanded(false)} src={uri}
        kind={video ? 'video' : 'image'} title={title} closeOnImageClick />}
      {!video && <span className="sr-only">Click the enlarged image again or press Escape to close.</span>}
    </>}
  </div>;
}
