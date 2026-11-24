import { FileText } from 'lucide-react';
import { SessionAssetFileLink } from '../MarkdownRenderer';
import { ExpandableSecureVideo } from '../shared/ExpandableSecureMedia';
import { resolveSessionAssetSrc, SecureAudio, SecureImage } from '../shared/SecureMedia';
import { appendSessionAssetDeviceScope } from '../shared/secureMediaRouting';
import type { SessionResourceScope } from '../chat/live-stream/SessionResourceLink';
import type { CompletedTodoProofItem } from '../chat/text/completedTodoProofItems';

const VIDEO = /\.(?:mp4|m4v|mov|webm|ogv)(?:[?#]|$)/i;
const AUDIO = /\.(?:aac|flac|m4a|mp3|oga|ogg|wav)(?:[?#]|$)/i;

export type ProofMediaKind = 'video' | 'audio' | 'image' | 'file' | null;

export function proofMediaKind(item: Pick<CompletedTodoProofItem, 'proofAssetPath' | 'proofImagePath' | 'proofMimeType'>): ProofMediaKind {
  const asset = item.proofAssetPath || '';
  if (item.proofMimeType?.startsWith('video/') || VIDEO.test(asset)) return 'video';
  if (item.proofMimeType?.startsWith('audio/') || AUDIO.test(asset)) return 'audio';
  if (item.proofImagePath) return 'image';
  return asset ? 'file' : null;
}

/** The completed to-do's proof: a playable video, audio with its frame, an image, or a file link. */
export function TodoProofMedia({ item, scope, className = '' }: {
  item: CompletedTodoProofItem; scope: SessionResourceScope; className?: string;
}) {
  const kind = proofMediaKind(item);
  if (!kind) return null;
  if (!scope.deviceId?.trim() || !scope.employeeId?.trim() || !scope.sessionId?.trim()) return null;
  const resolve = (value: string | undefined) => value
    ? resolveSessionAssetSrc([appendSessionAssetDeviceScope(value, scope)], { hostFileContext: scope })
    : undefined;
  const src = resolve(item.proofAssetPath || item.proofImagePath);
  const imageSrc = resolve(item.proofImagePath);
  if (!src) return null;
  return <div data-swipe-ignore className={`overflow-hidden rounded-lg border border-[var(--aglit-color-border)] bg-black/5 ${className}`}>
    {kind === 'video' ? <ExpandableSecureVideo src={src} poster={imageSrc} dialogTitle={item.content}
      className="max-h-72 w-full bg-black object-contain" aria-label={item.content} />
      : kind === 'audio' ? <div className="space-y-2 p-2">
        {imageSrc && <SecureImage src={imageSrc} alt={item.content} className="h-auto w-full object-contain" loading="lazy" />}
        <SecureAudio src={src} controls preload="metadata" className="w-full" aria-label={item.content} />
      </div>
        : kind === 'image' ? <SecureImage src={imageSrc} alt={item.content}
          className="h-auto max-h-80 w-full object-contain" loading="lazy" />
          : <SessionAssetFileLink href={src}
            className="flex items-center gap-2 p-2 text-xs text-[var(--aglit-color-text)] hover:bg-[var(--aglit-color-raised)]">
            <FileText size={13} className="shrink-0" />
            <span className="truncate">{item.proofLabel || 'Open proof file'}</span>
          </SessionAssetFileLink>}
  </div>;
}
