import { useState } from 'react';
import { type ApprovalResource, isApprovalAssetInScope } from '@aglit-ai/types';
import { Link2 } from 'lucide-react';
import { ExpandableSecureImage } from '../shared/ExpandableSecureMedia';
import { fetchArrayBufferWithSignedHeaders, resolveSessionAssetSrc } from '../shared/SecureMedia';
import { appendSessionAssetDeviceScope } from '../shared/secureMediaRouting';
import { type SessionResourceScope, SessionResourceLink } from './live-stream/SessionResourceLink';

export const approvalContextActionClass = 'inline-flex size-8 shrink-0 items-center justify-center rounded-md text-neutral-600 transition hover:bg-neutral-100 hover:text-neutral-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500';

export function ApprovalResourceAction({ resource, scope, inline = false, openOnMount, onLiveOpened }: {
  resource: ApprovalResource;
  scope: SessionResourceScope;
  inline?: boolean;
  openOnMount?: boolean;
  onLiveOpened?: () => void;
}) {
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(Boolean(openOnMount));
  const label = resource.label ?? 'Open resource';
  const actionClass = inline
    ? 'rounded-sm text-left underline underline-offset-2 hover:text-neutral-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500 disabled:opacity-60'
    : `${approvalContextActionClass} w-auto max-w-full gap-1 px-1.5 text-xs font-medium`;
  if (!resource.uri.startsWith('/session-assets/')) {
    return (
      <span title={label} className="min-w-0">
        <SessionResourceLink href={resource.uri} scope={scope} className={actionClass}
          openOnMount={openOnMount} onLiveOpened={onLiveOpened}>
          {inline ? label : <><Link2 size={14} aria-hidden="true" className="shrink-0" /><span className="truncate">{label}</span></>}
        </SessionResourceLink>
      </span>
    );
  }
  if (!isApprovalAssetInScope(resource.uri, scope.employeeId, scope.sessionId)) return null;
  const src = resolveSessionAssetSrc([appendSessionAssetDeviceScope(resource.uri, scope)]);
  const filename = decodeURIComponent(resource.uri.slice(resource.uri.lastIndexOf('/') + 1));
  const isImage = /\.(?:png|jpe?g|webp|gif|avif)$/i.test(filename);

  const open = async () => {
    if (!src || busy) return;
    setStatus('');
    if (isImage) {
      setPreview(value => !value);
      return;
    }
    setBusy(true);
    try {
      const data = await fetchArrayBufferWithSignedHeaders(src);
      const url = URL.createObjectURL(new Blob([data], { type: 'application/octet-stream' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch {
      setStatus('Could not open this saved resource.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className="min-w-0">
      <button type="button" className={actionClass} onClick={() => void open()} disabled={!src || busy}
        aria-label={label} title={label} aria-busy={busy} aria-expanded={isImage ? preview : undefined}>
        {inline ? label : <><Link2 size={14} aria-hidden="true" className="shrink-0" /><span className="truncate">{busy ? 'Opening…' : label}</span></>}
      </button>
      {status ? <span className="ml-1 text-xs" role="status">{status}</span> : null}
      {preview && isImage && src ? <ExpandableSecureImage src={src} alt={filename} dialogTitle={label} className="max-h-32 object-contain" /> : null}
    </span>
  );
}
