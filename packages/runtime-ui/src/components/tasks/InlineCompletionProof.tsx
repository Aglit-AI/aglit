import { useId, useState } from 'react';
import type { SessionTodoProof } from '@aglit-ai/types';

import { SecureImage, SecureVideo } from '../shared/SecureMedia';
import { appendSessionAssetDeviceScope } from '../shared/secureMediaRouting';
import { openExpandableMediaDialog } from '../shared/ExpandableSecureMedia';

/** Shared by notification, chat and task reviews; the original asset stays inspectable. */
export function InlineCompletionProof({ proof, deviceId, employeeId }: { proof: SessionTodoProof; deviceId?: string | null; employeeId?: string | null }) {
  const [expanded, setExpanded] = useState(false);
  const regionId = useId();
  const asset = proof.assetUri;
  if (!asset || !/^\/session-assets\/[^\s<>]+$/.test(asset)) return null;
  const uri = appendSessionAssetDeviceScope(asset, { deviceId, employeeId });
  const video = proof.mimeType?.startsWith('video/') || /\.(?:mp4|webm|mov)(?:[?#]|$)/i.test(uri);
  const title = proof.description || 'Completion proof';
  const buttonClass = 'min-h-11 rounded-lg px-3 text-xs underline underline-offset-2 focus-visible:outline focus-visible:outline-2';
  return <section data-swipe-ignore aria-label="Completion proof" className="my-3 min-w-0 rounded-xl border border-current/10">
    <div className="flex flex-wrap items-center justify-between gap-x-2 px-2">
      <button type="button" className={buttonClass} aria-expanded={expanded} aria-controls={regionId}
        onClick={() => setExpanded(value => !value)}>
        {expanded ? 'Collapse proof' : 'Expand proof'}
      </button>
      <button type="button" className={buttonClass}
        onClick={() => openExpandableMediaDialog({ src: uri, kind: video ? 'video' : 'image', title })}>
        Open larger
      </button>
    </div>
    <div id={regionId} className={expanded ? 'max-h-[70vh] overflow-auto overscroll-contain touch-pan-y p-2' :
      'max-h-64 overflow-hidden p-2'}>
      {video ? <SecureVideo src={uri} controls playsInline preload="metadata"
        className={expanded ? "block max-h-[60vh] w-full object-contain" : "block max-h-56 w-full object-contain"} /> :
        <SecureImage src={uri} alt={title} showRetry className={expanded ? "block h-auto w-full" : "block max-h-56 w-full object-contain"} />}
    </div>
  </section>;
}
