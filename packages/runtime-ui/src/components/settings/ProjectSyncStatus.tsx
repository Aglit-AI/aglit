import { Cloud, CheckCircle2, CloudOff, HardDrive, LoaderCircle, TriangleAlert } from 'lucide-react';
import { folderSyncNeedsSpace, folderSyncSpaceWarning } from './folderSyncSettings';

type Props = { name?: string; status?: string; message?: string; busy?: boolean; onCheck?(): void };
/** Receipt-derived status only; a failed request does not imply an offline device. */
export function ProjectSyncStatus({name='Project sync',status='pending',message,busy,onCheck}:Props) {
  const space=folderSyncNeedsSpace(message),offline=!!message&&/\b(?:offline|ECONNREFUSED|ECONNRESET|ENETUNREACH|network unavailable)\b|connection lost|request timed out/i.test(message);
  const conflict=status==='conflict',current=status==='current',syncing=status==='syncing';
  const label=space?'Needs storage':conflict?'Review changes':current?'Up to date':syncing?'Syncing':offline?'Waiting for connection':'Waiting to sync';
  const Icon=space?HardDrive:conflict||status==='blocked'?TriangleAlert:current?CheckCircle2:syncing?LoaderCircle:offline?CloudOff:Cloud;
  const reason=space?folderSyncSpaceWarning:conflict?'Concurrent edits are preserved in recovery and need review.':current?'The latest sync pass completed.':syncing?'Your project changes are being synchronized.':offline?'The source connection is unavailable. Your local files are kept.':
    /changed during read|file changed|source changed/i.test(message??'')?'A file changed during synchronization. Your edits are kept and will be retried.':
    /verification|pairing|authenticate|sign in/i.test(message??'')?'The source connection needs verification. Open Aglit on that device.':
    message?'The last sync attempt could not finish. Your local files are kept.':'This project is waiting for its next sync pass.';
  return <details className="relative min-w-0 max-w-full text-left open:basis-full open:w-full">
    <summary aria-label={`${name}: ${label}. Show sync status`} title={label} className={`ml-auto flex h-11 w-11 cursor-pointer list-none items-center justify-center rounded-lg focus-visible:outline focus-visible:outline-2 ${space||conflict||status==='blocked'?'text-amber-700':current?'text-emerald-700':'text-neutral-600'}`}>
      <Icon aria-hidden="true" className={`h-4 w-4 ${syncing?'animate-spin':''}`} /><span className="sr-only">{label}</span>
    </summary>
    <div className="w-full max-w-full space-y-2 rounded-xl border border-neutral-200 bg-white p-3 text-xs text-neutral-700 shadow-lg">
      <p className="font-semibold">{label}</p><p>{reason}</p>
      {!current&&!conflict&&<p>Sync retries automatically while Aglit is active and connected.</p>}
      {onCheck&&<button type="button" disabled={busy} onClick={onCheck} className="min-h-11 underline disabled:opacity-50">Check now</button>}
    </div>
  </details>;
}

