import { useState } from 'react';
import { type ApprovalResource, isApprovalAssetInScope } from '@aglit-ai/types';
import { ExternalLink } from 'lucide-react';
import { ExpandableSecureImage } from '../shared/ExpandableSecureMedia';
import { fetchArrayBufferWithSignedHeaders, resolveSessionAssetSrc } from '../shared/SecureMedia';
import { appendSessionAssetDeviceScope } from '../shared/secureMediaRouting';
import { type SessionResourceScope, SessionResourceLink } from './live-stream/SessionResourceLink';

export const approvalContextActionClass = 'inline-flex min-h-8 max-w-full items-center gap-1 rounded-md px-1.5 py-1 text-left text-xs font-medium text-neutral-600 transition hover:bg-neutral-100 hover:text-neutral-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500';

export function ApprovalResourceAction({ resource, scope, openOnMount, onLiveOpened }: {
  resource: ApprovalResource;
  scope: SessionResourceScope;
  openOnMount?: boolean;
  onLiveOpened?: () => void;
}) {
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(Boolean(openOnMount));
  const label = resource.label ?? 'Open resource';
  if (!resource.uri.startsWith('/session-assets/')) {
    return <SessionResourceLink href={resource.uri} scope={scope} className={approvalContextActionClass}
      openOnMount={openOnMount} onLiveOpened={onLiveOpened}>
      <ExternalLink size={14} aria-hidden="true" className="shrink-0" />
      <span className="min-w-0 truncate" title={label}>{label}</span>
    </SessionResourceLink>;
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
      <button type="button" className={approvalContextActionClass} onClick={() => void open()} disabled={!src || busy}>
        <ExternalLink size={14} aria-hidden="true" className="shrink-0" />
        <span className="min-w-0 truncate" title={label}>{busy ? 'Opening…' : label}</span>
      </button>
      {status ? <span className="ml-1 text-xs" role="status">{status}</span> : null}
      {preview && isImage && src ? <ExpandableSecureImage src={src} alt={filename} dialogTitle={label} className="max-h-32 object-contain" /> : null}
    </span>
  );
}
