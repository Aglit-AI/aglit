import {
  SecureAudio,
  SecureImage,
  SecureVideo,
  fetchTextWithSignedHeaders,
} from '@/components/shared/SecureMedia';

import { memo, useEffect, useState } from 'react';

import { File as FileIcon } from 'lucide-react';

type FilePreviewKind =
  | 'image'
  | 'video'
  | 'audio'
  | 'pdf'
  | 'model3d'
  | 'markdown'
  | 'text'
  | 'unknown';

function inferPreviewKind(filePath?: string, mimeType?: string): FilePreviewKind {
  const lowerPath = (filePath || '').toLowerCase();
  const lowerMime = (mimeType || '').toLowerCase();

  if (
    /\.(avif|bmp|gif|heic|heif|jpe?g|png|svg|tiff?|webp)$/i.test(lowerPath) ||
    lowerMime.startsWith('image/')
  ) {
    return 'image';
  }

  if (/\.(mp4|webm|mov|avi|mkv|m4v)$/i.test(lowerPath) || lowerMime.startsWith('video/')) {
    return 'video';
  }

  if (
    /\.(mp3|wav|m4a|aac|ogg|oga|opus|flac|weba|aif|aiff|amr|wma|caf|alac)$/i.test(lowerPath) ||
    lowerMime.startsWith('audio/')
  ) {
    return 'audio';
  }

  if (/\.pdf$/i.test(lowerPath) || lowerMime.includes('pdf')) {
    return 'pdf';
  }

  if (
    /\.(glb|gltf|stl|fbx)$/i.test(lowerPath) ||
    lowerMime.includes('gltf') ||
    lowerMime.includes('stl') ||
    lowerMime.includes('fbx')
  ) {
    return 'model3d';
  }

  if (
    /\.(md|mdx)$/i.test(lowerPath) ||
    lowerMime.includes('markdown') ||
    lowerMime === 'text/x-markdown'
  ) {
    return 'markdown';
  }

  if (
    /\.(txt|log|md|mdx|json|ya?ml|xml|csv|ts|tsx|js|jsx|py|java|go|rs|swift|c|cc|cpp|h|hpp|sh|bash|zsh|ps1|rb|php|html?|css|scss|sass|sql|toml|ini|conf|env)$/i.test(
      lowerPath
    ) ||
    lowerMime.startsWith('text/') ||
    lowerMime.includes('json') ||
    lowerMime.includes('xml')
  ) {
    return 'text';
  }

  return 'unknown';
}

export interface FilePreviewSurfaceProps {
  filePath?: string;
  sourceUrl?: string | null;
  mimeType?: string;
  className?: string;
  maxHeightClassName?: string;
}

const MAX_TEXT_PREVIEW_CHARS = 16_000;

export const FilePreviewSurface = memo(function FilePreviewSurface({
  filePath,
  sourceUrl,
  mimeType,
  className,
  maxHeightClassName = 'max-h-[180px]',
}: FilePreviewSurfaceProps) {
  const kind = inferPreviewKind(filePath, mimeType);
  const [textContent, setTextContent] = useState<string | null>(null);
  const [textPreviewState, setTextPreviewState] = useState<'idle' | 'loading' | 'ready' | 'error'>(
    'idle'
  );

  const containerClass = `overflow-hidden rounded-lg border border-black/10 bg-white/55 text-black ${className ?? ''}`;
  const markdownContainerClass = `overflow-hidden rounded-lg border border-black/10 bg-white/55 text-black ${className ?? ''}`;
  const mediaClass = `h-auto w-full object-contain bg-transparent ${maxHeightClassName}`;

  useEffect(() => {
    let isActive = true;

    if (!sourceUrl || (kind !== 'text' && kind !== 'markdown')) {
      setTextPreviewState('idle');
      setTextContent(null);
      return () => {
        isActive = false;
      };
    }

    setTextPreviewState('loading');
    setTextContent(null);

    void fetchTextWithSignedHeaders(sourceUrl)
      .then(content => {
        if (!isActive) {
          return;
        }
        const normalized =
          content.length > MAX_TEXT_PREVIEW_CHARS
            ? `${content.slice(0, MAX_TEXT_PREVIEW_CHARS)}\n...`
            : content;
        setTextContent(normalized);
        setTextPreviewState('ready');
      })
      .catch(() => {
        if (!isActive) {
          return;
        }
        setTextPreviewState('error');
        setTextContent(null);
      });

    return () => {
      isActive = false;
    };
  }, [kind, sourceUrl]);

  if (!sourceUrl) {
    return null;
  }

  if (kind === 'image') {
    return (
      <div className={containerClass}>
        <SecureImage src={sourceUrl} alt="" className={mediaClass} />
      </div>
    );
  }

  if (kind === 'video') {
    return (
      <div className={containerClass}>
        <SecureVideo src={sourceUrl} controls preload="metadata" className={mediaClass} />
      </div>
    );
  }

  if (kind === 'audio') {
    return (
      <div className={containerClass}>
        <div className="p-2">
          <SecureAudio src={sourceUrl} controls className="w-full" preload="metadata" />
        </div>
      </div>
    );
  }

  if (kind === 'pdf') {
    return (
      <div className={containerClass}>
        <iframe
          src={sourceUrl}
          className={`w-full ${maxHeightClassName} border-0`}
          title="PDF preview"
        />
      </div>
    );
  }

  if (kind === 'markdown') {
    return (
      <div className={markdownContainerClass}>
        {textPreviewState === 'ready' && textContent !== null ? (
          <pre
            className={`w-full overflow-auto whitespace-pre-wrap p-3 text-[11px] font-mono text-black ${maxHeightClassName}`}
          >
            {textContent}
          </pre>
        ) : textPreviewState === 'loading' ? (
          <div
            className={`flex w-full items-center justify-center text-xs text-black/65 ${maxHeightClassName}`}
          >
            Loading preview...
          </div>
        ) : (
          <div
            className={`flex w-full items-center justify-center gap-2 text-xs text-black/65 ${maxHeightClassName}`}
          >
            <FileIcon className="h-4 w-4" />
            Preview unavailable
          </div>
        )}
      </div>
    );
  }

  if (kind === 'text') {
    return (
      <div className={containerClass}>
        {textPreviewState === 'ready' && textContent !== null ? (
          <pre
            className={`w-full overflow-auto whitespace-pre-wrap p-3 text-[11px] font-mono text-black ${maxHeightClassName}`}
          >
            {textContent}
          </pre>
        ) : textPreviewState === 'loading' ? (
          <div
            className={`flex w-full items-center justify-center text-xs text-black/65 ${maxHeightClassName}`}
          >
            Loading preview...
          </div>
        ) : (
          <div
            className={`flex w-full items-center justify-center gap-2 text-xs text-black/65 ${maxHeightClassName}`}
          >
            <FileIcon className="h-4 w-4" />
            Preview unavailable
          </div>
        )}
      </div>
    );
  }

  return (
    <div className={containerClass}>
      <div
        className={`flex w-full items-center justify-center gap-2 text-xs text-black/65 ${maxHeightClassName}`}
      >
        <FileIcon className="h-4 w-4" />
        Preview unavailable
      </div>
    </div>
  );
});
