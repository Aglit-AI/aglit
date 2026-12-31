import {
  SecureAudio,
  SecureImage,
  SecureVideo,
  fetchArrayBufferWithSignedHeaders,
  fetchTextWithSignedHeaders,
} from '@/components/shared/SecureMedia';

import { memo, useEffect, useState } from 'react';

import { PreviewBoundary } from './PreviewBoundary';
import { FileTextContent } from './FileTextPreview';
import {
  type SpreadsheetPreview,
  parseArchivePreview,
  parseDelimitedPreview,
  parseXlsxPreview,
} from './spreadsheetPreview';

export type FilePreviewKind =
  | 'image'
  | 'video'
  | 'audio'
  | 'pdf'
  | 'model3d'
  | 'markdown'
  | 'spreadsheet'
  | 'archive'
  | 'text'
  | 'unknown';

export function inferPreviewKind(filePath?: string, mimeType?: string): FilePreviewKind {
  const lowerPath = (filePath || '').split(/[?#]/, 1)[0].toLowerCase();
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
    /\.(xlsx|xlsm|csv|tsv)$/i.test(lowerPath) ||
    lowerMime.includes('spreadsheet') ||
    lowerMime.includes('excel') ||
    lowerMime.includes('text/csv')
  ) {
    return 'spreadsheet';
  }

  if (/\.zip$/i.test(lowerPath) || lowerMime.includes('zip')) {
    return 'archive';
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

/** Unsupported formats still get the shared text preview instead of a dead end. */
const usesTextFilePreview = (kind: FilePreviewKind): boolean =>
  kind === 'text' || kind === 'markdown' || kind === 'unknown' || kind === 'model3d';

/** Previews that read the whole file to show a small part of it. */
export const readsWholeFileForPreview = (kind: FilePreviewKind): boolean =>
  usesTextFilePreview(kind) || kind === 'spreadsheet' || kind === 'archive';

export interface FilePreviewSurfaceProps {
  filePath?: string;
  sourceUrl?: string | null;
  mimeType?: string;
  className?: string;
  maxHeightClassName?: string;
}

const MAX_TEXT_PREVIEW_CHARS = 16_000;

export const FilePreviewSurface = memo(function FilePreviewSurface(props: FilePreviewSurfaceProps) {
  return <PreviewBoundary key={props.sourceUrl ?? props.filePath}><FilePreviewContent {...props} /></PreviewBoundary>;
});

const FilePreviewContent = memo(function FilePreviewContent({
  filePath,
  sourceUrl,
  mimeType,
  className,
  maxHeightClassName = 'max-h-[180px]',
}: FilePreviewSurfaceProps) {
  const kind = inferPreviewKind(filePath, mimeType);
  const usesTextPreview = usesTextFilePreview(kind);
  const [textContent, setTextContent] = useState<string | null>(null);
  const [textPreviewState, setTextPreviewState] = useState<'idle' | 'loading' | 'ready' | 'error'>(
    'idle'
  );
  const [filePreviewState, setFilePreviewState] = useState<'idle' | 'loading' | 'ready' | 'error'>(
    'idle'
  );
  const [filePreviewError, setFilePreviewError] = useState('');
  const [spreadsheet, setSpreadsheet] = useState<SpreadsheetPreview | null>(null);
  const [archiveEntries, setArchiveEntries] = useState<string[]>([]);
  const [activeSheet, setActiveSheet] = useState(0);

  const containerClass = `overflow-hidden rounded-lg border border-border/70 bg-card/60 text-foreground ${className ?? ''}`;
  const mediaClass = `h-auto w-full object-contain bg-transparent ${maxHeightClassName}`;

  useEffect(() => {
    let isActive = true;

    if (!sourceUrl || !usesTextPreview) {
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
  }, [usesTextPreview, sourceUrl]);

  useEffect(() => {
    let active = true;
    if (!sourceUrl || (kind !== 'spreadsheet' && kind !== 'archive')) {
      setFilePreviewState('idle');
      setSpreadsheet(null);
      setArchiveEntries([]);
      return () => {
        active = false;
      };
    }
    setFilePreviewState('loading');
    setFilePreviewError('');
    setSpreadsheet(null);
    setArchiveEntries([]);
    setActiveSheet(0);
    const extension = (filePath || sourceUrl).split(/[?#]/, 1)[0].toLowerCase();
    void (async () => {
      try {
        if (/\.(csv|tsv)$/.test(extension)) {
          const source = await fetchTextWithSignedHeaders(sourceUrl);
          if (active)
            setSpreadsheet(parseDelimitedPreview(source, extension.endsWith('.tsv') ? '\t' : ','));
        } else {
          const buffer = await fetchArrayBufferWithSignedHeaders(sourceUrl);
          if (!active) return;
          if (kind === 'archive') setArchiveEntries(parseArchivePreview(buffer));
          else setSpreadsheet(parseXlsxPreview(buffer));
        }
        if (active) setFilePreviewState('ready');
      } catch (error) {
        if (!active) return;
        setFilePreviewError(
          error instanceof Error ? error.message : 'This file could not be previewed.'
        );
        setFilePreviewState('error');
      }
    })();
    return () => {
      active = false;
    };
  }, [filePath, kind, sourceUrl]);

  const downloadFile = async () => {
    if (!sourceUrl) return;
    try {
      const bytes = await fetchArrayBufferWithSignedHeaders(sourceUrl);
      const blobUrl = URL.createObjectURL(
        new Blob([bytes], { type: mimeType || 'application/octet-stream' })
      );
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = filePath?.split('/').at(-1) || 'download';
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
    } catch (error) {
      setFilePreviewError(error instanceof Error ? error.message : 'Download failed.');
    }
  };

  if (!sourceUrl) {
    return null;
  }

  if (kind === 'image') {
    return (
      <div className={containerClass} data-file-preview-image>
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

  if (usesTextPreview) {
    if (textPreviewState === 'loading')
      return <div className={`${containerClass} p-4 text-sm`}>Loading preview…</div>;
    if (textPreviewState !== 'ready' || textContent === null)
      return (
        <div className={`${containerClass} p-4 text-sm`}>This file could not be previewed.</div>
      );
    return (
      <div className={className}>
        <FileTextContent content={textContent} filePath={filePath} language={kind === 'markdown' ? 'markdown' : undefined} heightClassName={maxHeightClassName} />
      </div>
    );
  }

  if (kind === 'spreadsheet' || kind === 'archive') {
    const sheet = spreadsheet?.sheets[activeSheet];
    const width = Math.max(0, ...(sheet?.rows.map(row => row.length) ?? []));
    return (
      <div className={`${containerClass} flex h-full min-h-0 flex-col`}>
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border/70 px-3 py-2 text-sm">
          <span className="truncate font-medium">
            {filePath?.split('/').at(-1) || (kind === 'archive' ? 'Archive' : 'Spreadsheet')}
          </span>
          <button
            type="button"
            onClick={() => void downloadFile()}
            className="shrink-0 rounded border border-border px-2 py-1 hover:bg-accent"
          >
            Download
          </button>
        </div>
        {filePreviewState === 'loading' ? (
          <div className="p-4 text-sm">Loading preview…</div>
        ) : null}
        {filePreviewError ? (
          <div className="p-4 text-sm text-destructive">{filePreviewError}</div>
        ) : null}
        {kind === 'archive' && filePreviewState === 'ready' ? (
          <div className="min-h-0 overflow-auto p-3 text-sm">
            <p className="mb-2 text-muted-foreground">{archiveEntries.length} files shown</p>
            <ul className="space-y-1 font-mono text-xs">
              {archiveEntries.map(entry => (
                <li key={entry} className="break-all">
                  {entry}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {kind === 'spreadsheet' && filePreviewState === 'ready' && spreadsheet ? (
          <>
            {spreadsheet.sheets.length > 1 ? (
              <div className="flex shrink-0 gap-1 overflow-x-auto border-b border-border/70 p-2">
                {spreadsheet.sheets.map((item, index) => (
                  <button
                    key={`${item.name}-${index}`}
                    type="button"
                    onClick={() => setActiveSheet(index)}
                    className={`rounded px-2 py-1 text-xs ${index === activeSheet ? 'bg-accent font-semibold' : 'hover:bg-accent/60'}`}
                  >
                    {item.name}
                  </button>
                ))}
              </div>
            ) : null}
            <div className="min-h-0 overflow-auto">
              <table className="min-w-full border-collapse text-left text-xs">
                <tbody>
                  {sheet?.rows.map((row, rowIndex) => (
                    <tr key={rowIndex}>
                      <th
                        scope="row"
                        className="sticky left-0 z-10 border border-border/70 bg-muted px-2 py-1 font-normal text-muted-foreground"
                      >
                        {rowIndex + 1}
                      </th>
                      {Array.from({ length: width }, (_, columnIndex) => (
                        <td
                          key={columnIndex}
                          className="min-w-24 max-w-72 truncate border border-border/70 px-2 py-1"
                          title={row[columnIndex] || ''}
                        >
                          {row[columnIndex] || ''}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {spreadsheet.truncated ? (
              <p className="shrink-0 border-t border-border/70 px-3 py-2 text-xs text-muted-foreground">
                Showing the first 100 rows, 30 columns, and 3 sheets. Download for the full file.
              </p>
            ) : null}
          </>
        ) : null}
      </div>
    );
  }

  return (
    <div
      className={`${containerClass} flex h-full flex-col items-start justify-center gap-3 p-4 text-sm`}
    >
      <p>Preview is not available for this file type.</p>
      <button
        type="button"
        onClick={() => void downloadFile()}
        className="rounded border border-border px-3 py-1.5 hover:bg-accent"
      >
        Download file
      </button>
      {filePreviewError ? <p className="text-destructive">{filePreviewError}</p> : null}
    </div>
  );
});
