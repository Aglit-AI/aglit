import { FileText } from 'lucide-react';
import { ExpandableSecureVideo } from '../shared/ExpandableSecureMedia';
import { SecureAudio, SecureImage } from '../shared/SecureMedia';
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
export function TodoProofMedia({ item, className = '' }: { item: CompletedTodoProofItem; className?: string }) {
  const kind = proofMediaKind(item);
  if (!kind) return null;
  const src = item.proofAssetPath || item.proofImagePath;
  return <div data-swipe-ignore className={`overflow-hidden rounded-lg border border-[var(--aglit-color-border)] bg-black/5 ${className}`}>
    {kind === 'video' ? <ExpandableSecureVideo src={src} poster={item.proofImagePath} dialogTitle={item.content}
      className="max-h-72 w-full bg-black object-contain" aria-label={item.content} />
      : kind === 'audio' ? <div className="space-y-2 p-2">
        {item.proofImagePath && <SecureImage src={item.proofImagePath} alt={item.content} className="h-auto w-full object-contain" loading="lazy" />}
        <SecureAudio src={src} controls preload="metadata" className="w-full" aria-label={item.content} />
      </div>
        : kind === 'image' ? <SecureImage src={item.proofImagePath} alt={item.content}
          className="h-auto max-h-80 w-full object-contain" loading="lazy" />
          : <a href={item.proofAssetPath} className="flex items-center gap-2 p-2 text-xs text-[var(--aglit-color-text)] hover:bg-[var(--aglit-color-raised)]">
            <FileText size={13} className="shrink-0" />
            <span className="truncate">{item.proofLabel || 'Open proof file'}</span>
          </a>}
  </div>;
}
