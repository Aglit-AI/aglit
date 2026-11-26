import { useCallback, useEffect, useState } from 'react';
import type { SessionTodoProof } from '@aglit-ai/types';
import { SecureImage, SecureVideo } from '../shared/SecureMedia';
import { useProofAssetUrl } from '../shared/useProofAssetUrl';
import { MediaAssetDialog } from '../shared/ExpandableSecureMedia';

function ProofLoadError({ onFailure }: { onFailure: () => void }) {
  useEffect(onFailure, [onFailure]);
  return <span role="status">Proof unavailable</span>;
}

/** The same wrapping thumbnails appear in notification, chat and task reviews. */
export function CompletionProofGallery({ proofs, deviceId, employeeId }: { proofs: SessionTodoProof[]; deviceId?: string | null; employeeId?: string | null }) {
  return <div data-swipe-ignore aria-label="Completion proofs" className="my-3 flex min-w-0 flex-wrap items-start gap-2">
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
  const unavailable = <div role="status" className="space-y-2 break-words p-2 text-xs">
    <p>Proof unavailable. Its computer may be offline.</p>
    <button type="button" className="min-h-11 rounded border px-2" onClick={() => { setMediaFailed(false); onRetry(); }}>Retry</button>
    <p className="whitespace-pre-wrap">{proof.description || 'Read the text completion summary on this card.'}</p>
  </div>;
  return <div data-swipe-ignore className="min-w-0 overflow-hidden rounded-lg border border-current/20" style={{ width: failed || mediaFailed ? '100%' : 'calc((100% - 24px) / 4)', minWidth: 44 }}>
    {failed || mediaFailed ? unavailable : !uri ? <p role="status" className="min-h-11 p-2 text-xs">Loading proof…</p> : <>
      <button type="button" aria-label={`Enlarge proof: ${title}`} title={title}
        className="block min-h-11 w-full cursor-zoom-in rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
        onClick={() => setExpanded(true)}>
        {video ? <SecureVideo src={uri} onError={failMedia} muted playsInline preload="metadata" className="pointer-events-none block h-auto max-h-40 w-full object-contain" /> :
          <SecureImage src={uri} alt={title} className="block h-auto max-h-40 w-full object-contain" errorFallback={<ProofLoadError onFailure={failMedia} />} />}
      </button>
      {expanded && <MediaAssetDialog isOpen onClose={() => setExpanded(false)} src={uri}
        kind={video ? 'video' : 'image'} title={title} closeOnImageClick />}
      {!video && <span className="sr-only">Click the enlarged image again or press Escape to close.</span>}
    </>}
  </div>;
}
