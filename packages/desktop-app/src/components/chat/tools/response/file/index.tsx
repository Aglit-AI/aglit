/**
 * File tool response components
 */
import { memo } from 'react';

import { Eye, File, FileEdit, ImageIcon, Pencil, Trash2, XCircle } from 'lucide-react';

import { KeyValueGrid } from '../../browserPreviewUtils';
import { ToolResponseProps, extractTypedOutput } from '../../shared';

function formatPath(path: string | undefined): string {
  if (!path) return '';
  const parts = path.split('/');
  if (parts.length > 4) {
    return '.../' + parts.slice(-3).join('/');
  }
  return path;
}

function extractContentText(content: unknown): string | null {
  if (!Array.isArray(content)) return null;
  const textChunks = content
    .map(item => {
      if (!item || typeof item !== 'object') return null;
      const record = item as { type?: string; text?: string };
      return record.type === 'text' && typeof record.text === 'string' ? record.text : null;
    })
    .filter((value): value is string => Boolean(value));
  if (textChunks.length === 0) return null;
  return textChunks.join('\n');
}

// p1_file_view
export const FileViewResponse = memo(({ args, isError, result, _meta }: ToolResponseProps) => {
  const argsPath = typeof args.file_path === 'string' ? args.file_path : undefined;
  const output = extractTypedOutput<{
    success?: boolean;
    filePath?: string;
    content?: string;
    totalLines?: number;
    isTruncated?: boolean;
    mimeType?: string;
    isError?: boolean;
    _meta?: Record<string, unknown>;
    contentItems?: unknown[];
  }>(result, _meta);
  const meta = output?._meta;
  const metaFilePath =
    meta && typeof meta.filePath === 'string' ? (meta.filePath as string) : undefined;
  const contentItems = output?.contentItems ?? output?.content;
  const contentText = extractContentText(contentItems);
  const filePath = output?.filePath || metaFilePath || argsPath;
  const content = output?.content ?? contentText;
  const totalLines = output?.totalLines;
  const isTruncated = output?.isTruncated;
  const mimeType = output?.mimeType;
  const hasError = output?.success === false || output?.isError === true || isError;
  const success = !hasError;
  return (
    <div className="space-y-3 rounded-lg border border-slate-800/70 bg-slate-900/60 p-3">
      <div className={`flex items-center gap-2 ${success ? 'text-emerald-300' : 'text-rose-300'}`}>
        {hasError ? <XCircle size={16} /> : <Eye size={16} />}
        <span className="font-medium">File View {filePath ? formatPath(filePath) : ''}</span>
      </div>
      <KeyValueGrid
        rows={[
          { label: 'Lines', value: totalLines },
          { label: 'Truncated', value: isTruncated },
          { label: 'MIME', value: mimeType },
          { label: 'Result', value: contentItems ? 'content' : undefined },
        ]}
      />
      {content && (
        <pre className="px-3 py-2 rounded bg-slate-950 border border-slate-800 text-xs text-slate-300 font-mono overflow-x-auto max-h-[200px]">
          {content.length > 1000 ? content.slice(0, 1000) + '\n...' : content}
        </pre>
      )}
    </div>
  );
});
FileViewResponse.displayName = 'FileViewResponse';

// p1_file_write
export const FileWriteResponse = memo(({ args, isError, result, _meta }: ToolResponseProps) => {
  const argsPath = typeof args.file_path === 'string' ? args.file_path : undefined;
  const output = extractTypedOutput<{ success?: boolean; filePath?: string; bytesWritten?: number }>(
    result,
    _meta
  );
  const meta = (output as { _meta?: Record<string, unknown> } | null)?._meta;
  const metaFilePath =
    meta && typeof meta.filePath === 'string' ? (meta.filePath as string) : undefined;
  const contentItems = (output as { content?: unknown[] } | null)?.content;
  const contentText = extractContentText(contentItems);
  const rawIsError = (output as { isError?: boolean } | null)?.isError;
  const filePath = output?.filePath || metaFilePath || argsPath;
  const hasError = output?.success === false || rawIsError === true || isError;
  const success = !hasError;
  const bytesWritten = output?.bytesWritten;
  return (
    <div className="space-y-3 rounded-lg border border-emerald-900/60 bg-emerald-950/20 p-3">
      <div
        className={`flex items-center gap-2 ${success ? 'text-emerald-300' : 'text-rose-300'}`}
      >
        {hasError ? <XCircle size={16} /> : <File size={16} />}
        <span className="font-medium">{success ? 'File Written' : 'Write Failed'}</span>
      </div>
      {filePath && (
        <div className="rounded-md border border-emerald-900/60 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-100/80 font-mono break-all">
          {filePath}
        </div>
      )}
      <KeyValueGrid rows={[{ label: 'Bytes', value: bytesWritten }]} />
      {contentText && (
        <pre className="px-3 py-2 rounded bg-slate-950 border border-emerald-900/40 text-xs text-emerald-50/80 font-mono overflow-x-auto max-h-[160px]">
          {contentText.length > 600 ? contentText.slice(0, 600) + '\n...' : contentText}
        </pre>
      )}
    </div>
  );
});
FileWriteResponse.displayName = 'FileWriteResponse';

// p1_file_update
export const FileUpdateResponse = memo(({ args, isError, result, _meta }: ToolResponseProps) => {
  const argsPath = typeof args.file_path === 'string' ? args.file_path : undefined;
  const output = extractTypedOutput<{
    success?: boolean;
    filePath?: string;
    diff?: string;
    linesModified?: number;
  }>(result, _meta);
  const meta = (output as { _meta?: Record<string, unknown> } | null)?._meta;
  const metaFilePath =
    meta && typeof meta.filePath === 'string' ? (meta.filePath as string) : undefined;
  const contentItems = (output as { content?: unknown[] } | null)?.content;
  const contentText = extractContentText(contentItems);
  const rawIsError = (output as { isError?: boolean } | null)?.isError;
  const filePath = output?.filePath || metaFilePath || argsPath;
  const diff = output?.diff;
  const linesModified = output?.linesModified;
  const hasError = output?.success === false || rawIsError === true || isError;
  const success = !hasError;
  return (
    <div className="space-y-3 rounded-lg border border-amber-900/60 bg-amber-950/20 p-3">
      <div className={`flex items-center gap-2 ${success ? 'text-amber-300' : 'text-rose-300'}`}>
        {hasError ? <XCircle size={16} /> : <FileEdit size={16} />}
        <span className="font-medium">{success ? 'File Updated' : 'Update Failed'}</span>
      </div>
      {filePath && (
        <div className="rounded-md border border-amber-900/60 bg-amber-950/30 px-3 py-2 text-xs text-amber-100/80 font-mono break-all">
          {filePath}
        </div>
      )}
      <KeyValueGrid rows={[{ label: 'Lines', value: linesModified }]} />
      {diff && (
        <pre className="px-3 py-2 rounded bg-slate-950 border border-amber-900/40 text-xs text-amber-50/80 font-mono overflow-x-auto max-h-[200px]">
          {diff.length > 1000 ? diff.slice(0, 1000) + '\n...' : diff}
        </pre>
      )}
      {!diff && contentText && (
        <pre className="px-3 py-2 rounded bg-slate-950 border border-amber-900/40 text-xs text-amber-50/80 font-mono overflow-x-auto max-h-[200px]">
          {contentText.length > 800 ? contentText.slice(0, 800) + '\n...' : contentText}
        </pre>
      )}
    </div>
  );
});
FileUpdateResponse.displayName = 'FileUpdateResponse';

// p1_file_delete
export const FileDeleteResponse = memo(({ args, isError, result, _meta }: ToolResponseProps) => {
  const argsPath = typeof args.file_path === 'string' ? args.file_path : undefined;
  const output = extractTypedOutput<{ success?: boolean; filePath?: string }>(result, _meta);
  const meta = (output as { _meta?: Record<string, unknown> } | null)?._meta;
  const metaFilePath =
    meta && typeof meta.filePath === 'string' ? (meta.filePath as string) : undefined;
  const contentItems = (output as { content?: unknown[] } | null)?.content;
  const contentText = extractContentText(contentItems);
  const rawIsError = (output as { isError?: boolean } | null)?.isError;
  const filePath = output?.filePath || metaFilePath || argsPath;
  const hasError = output?.success === false || rawIsError === true || isError;
  const success = !hasError;
  return (
    <div className="space-y-3 rounded-lg border border-rose-900/60 bg-rose-950/20 p-3">
      <div className={`flex items-center gap-2 ${success ? 'text-emerald-300' : 'text-rose-300'}`}>
        {hasError ? <XCircle size={16} /> : <Trash2 size={16} />}
        <span className="font-medium">{success ? 'File Deleted' : 'Delete Failed'}</span>
      </div>
      {filePath && (
        <div className="rounded-md border border-rose-900/60 bg-rose-950/30 px-3 py-2 text-xs text-rose-100/80 font-mono break-all">
          {filePath}
        </div>
      )}
      {contentText && (
        <pre className="px-3 py-2 rounded bg-slate-950 border border-rose-900/40 text-xs text-rose-50/80 font-mono overflow-x-auto max-h-[140px]">
          {contentText.length > 600 ? contentText.slice(0, 600) + '\n...' : contentText}
        </pre>
      )}
    </div>
  );
});
FileDeleteResponse.displayName = 'FileDeleteResponse';

// p1_file_image_analyze
export const FileImageAnalyzeResponse = memo(({ args, isError, result, _meta }: ToolResponseProps) => {
  const argsPath = typeof args.file_path === 'string' ? args.file_path : undefined;
  const output = extractTypedOutput<{
    success?: boolean;
    filePath?: string;
    analysis?: string;
    boundingBoxes?: unknown[];
  }>(result, _meta);
  const meta = (output as { _meta?: Record<string, unknown> } | null)?._meta;
  const metaFilePath =
    meta && typeof meta.filePath === 'string' ? (meta.filePath as string) : undefined;
  const contentItems = (output as { content?: unknown[] } | null)?.content;
  const contentText = extractContentText(contentItems);
  const rawIsError = (output as { isError?: boolean } | null)?.isError;
  const filePath = output?.filePath || metaFilePath || argsPath;
  const analysis = output?.analysis;
  const boundingBoxes = Array.isArray(output?.boundingBoxes) ? output?.boundingBoxes : undefined;
  const hasError = output?.success === false || rawIsError === true || isError;
  const success = !hasError;
  const displayAnalysis = analysis || contentText;
  return (
    <div className="space-y-3 rounded-lg border border-purple-900/60 bg-purple-950/20 p-3">
      <div
        className={`flex items-center gap-2 ${success ? 'text-purple-300' : 'text-rose-300'}`}
      >
        {hasError ? <XCircle size={16} /> : <ImageIcon size={16} />}
        <span className="font-medium">{success ? 'Image Analyzed' : 'Analysis Failed'}</span>
      </div>
      {filePath && (
        <div className="rounded-md border border-purple-900/60 bg-purple-950/30 px-3 py-2 text-xs text-purple-100/80 font-mono break-all">
          {filePath}
        </div>
      )}
      <KeyValueGrid rows={[{ label: 'Regions', value: boundingBoxes?.length }]} />
      {displayAnalysis && <div className="text-sm text-slate-300">{displayAnalysis}</div>}
    </div>
  );
});
FileImageAnalyzeResponse.displayName = 'FileImageAnalyzeResponse';

// p1_file_annotate
export const FileAnnotateResponse = memo(({ args, isError, result, _meta }: ToolResponseProps) => {
  const argsPath = typeof args.assetPath === 'string' ? args.assetPath : undefined;
  const label = typeof args.label === 'string' ? args.label : undefined;
  const output = extractTypedOutput<{
    success?: boolean;
    annotatedAssetPath?: string;
    annotationCount?: number;
  }>(result, _meta);
  const meta = (output as { _meta?: Record<string, unknown> } | null)?._meta;
  const metaWindowId =
    meta && typeof meta.windowId === 'string' ? (meta.windowId as string) : undefined;
  const contentItems = (output as { content?: unknown[] } | null)?.content;
  const contentText = extractContentText(contentItems);
  const rawIsError = (output as { isError?: boolean } | null)?.isError;
  const annotatedAssetPath = output?.annotatedAssetPath;
  const annotationCount = output?.annotationCount;
  const hasError = output?.success === false || rawIsError === true || isError;
  const success = !hasError;
  return (
    <div className="space-y-3 rounded-lg border border-blue-900/60 bg-blue-950/20 p-3">
      <div className={`flex items-center gap-2 ${success ? 'text-blue-300' : 'text-rose-300'}`}>
        {hasError ? <XCircle size={16} /> : <Pencil size={16} />}
        <span className="font-medium">{success ? 'Asset Annotated' : 'Annotation Failed'}</span>
      </div>
      {argsPath && (
        <div className="rounded-md border border-blue-900/60 bg-blue-950/30 px-3 py-2 text-xs text-blue-100/80 font-mono break-all">
          {argsPath}
        </div>
      )}
      {label && <div className="text-xs text-slate-300">Label: {label}</div>}
      <KeyValueGrid
        rows={[
          { label: 'Count', value: annotationCount },
          { label: 'Output', value: annotatedAssetPath, mono: true },
          { label: 'Window', value: metaWindowId, mono: true },
        ]}
      />
      {contentText && (
        <div className="text-xs text-slate-400">{contentText.slice(0, 200)}</div>
      )}
    </div>
  );
});
FileAnnotateResponse.displayName = 'FileAnnotateResponse';

// p1_file_search
export const FileSearchResponse = memo(({ args, isError, result, _meta }: ToolResponseProps) => {
  const argsPath = typeof args.path === 'string' ? args.path : undefined;
  const output = extractTypedOutput<{
    success?: boolean;
    matches?: string;
    matchCount?: number;
    searchPath?: string;
    searchMode?: string;
  }>(result, _meta);
  const meta = (output as { _meta?: Record<string, unknown> } | null)?._meta;
  const metaWindowId =
    meta && typeof meta.windowId === 'string' ? (meta.windowId as string) : undefined;
  const matches = output?.matches;
  const matchCount = output?.matchCount;
  const searchPath = output?.searchPath || argsPath;
  const searchMode = output?.searchMode;
  const contentItems = (output as { content?: unknown[] } | null)?.content;
  const contentText = extractContentText(contentItems);
  const rawIsError = (output as { isError?: boolean } | null)?.isError;
  const hasError = output?.success === false || rawIsError === true || isError;
  const success = !hasError;
  const displayMatches = matches || contentText;
  return (
    <div className="space-y-3 rounded-lg border border-slate-800/70 bg-slate-900/60 p-3">
      <div className={`flex items-center gap-2 ${success ? 'text-slate-200' : 'text-rose-300'}`}>
        {hasError ? <XCircle size={16} /> : <File size={16} />}
        <span className="font-medium">{success ? 'Search Results' : 'Search Failed'}</span>
      </div>
      {searchPath && (
        <div className="rounded-md border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs text-slate-300 font-mono break-all">
          {searchPath}
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: 'Matches', value: matchCount },
          { label: 'Mode', value: searchMode },
          { label: 'Window', value: metaWindowId, mono: true },
        ]}
      />
      {displayMatches && (
        <pre className="px-3 py-2 rounded bg-slate-950 border border-slate-800 text-xs text-slate-300 font-mono overflow-x-auto max-h-[220px]">
          {displayMatches.length > 1200 ? displayMatches.slice(0, 1200) + '\n...' : displayMatches}
        </pre>
      )}
    </div>
  );
});
FileSearchResponse.displayName = 'FileSearchResponse';
