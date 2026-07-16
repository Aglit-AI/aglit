/**
 * File tool response components
 */
import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';
import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import {
  ExternalLink,
  Eye,
  File,
  FileEdit,
  FileText,
  ImageIcon,
  Pencil,
  Trash2,
  XCircle,
} from 'lucide-react';

import { SecureImage } from '../../../../shared/SecureMedia';
import { SplitDiffPreview } from '../../../live-stream/SplitDiffPreview';
import { FilePreviewSurface, inferPreviewKind } from '../../../shared/FilePreviewSurface';
import { KeyValueGrid } from '../../browserPreviewUtils';
import { redactSessionPathForDisplay, redactSessionPathsInText } from '../../filePathPrivacy';
import { ToolResponseProps, extractTypedOutput } from '../../shared';
import { Model3DPreview } from './Model3DPreview';

function formatPath(path: string | undefined): string {
  const redactedPath = redactSessionPathForDisplay(path);
  if (!redactedPath) return '';
  const parts = redactedPath.split('/');
  if (parts.length > 4) {
    return '.../' + parts.slice(-3).join('/');
  }
  return redactedPath;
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
export const FileViewResponse = memo(
  ({ args, isError, result, _meta, sessionId }: ToolResponseProps) => {
    const { t } = useTypedTranslation();
    const argsPath =
      typeof args.path === 'string'
        ? args.path
        : typeof args.file_path === 'string'
          ? args.file_path
          : undefined;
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
    const directResultText = typeof result === 'string' && result.trim().length > 0 ? result : null;
    const filePath = output?.filePath || metaFilePath || argsPath;
    const displayFilePath = redactSessionPathForDisplay(filePath);
    const structuredContent =
      typeof output?.content === 'string' && output.content.trim().length > 0
        ? output.content
        : null;
    const content = structuredContent ?? contentText ?? directResultText;
    const totalLines = output?.totalLines;
    const isTruncated = output?.isTruncated;
    const mimeType = output?.mimeType;
    const hasError = output?.success === false || output?.isError === true || isError;
    const lowerPath = typeof filePath === 'string' ? filePath.toLowerCase() : '';
    const show3dPreview =
      Boolean(filePath) &&
      (lowerPath.endsWith('.glb') ||
        lowerPath.endsWith('.gltf') ||
        lowerPath.endsWith('.stl') ||
        lowerPath.endsWith('.fbx') ||
        (typeof mimeType === 'string' &&
          (mimeType.toLowerCase().includes('gltf') ||
            mimeType.toLowerCase().includes('stl') ||
            mimeType.toLowerCase().includes('fbx'))));
    const sourceUrl = filePath
      ? resolveSessionAssetSrc(
          [filePath],
          sessionId ? { hostFileContext: { sessionId } } : undefined
        )
      : null;
    const sourcePreviewKind = sourceUrl ? inferPreviewKind(filePath, mimeType) : 'unknown';
    const hasSourcePreview =
      Boolean(sourceUrl) && sourcePreviewKind !== 'unknown' && sourcePreviewKind !== 'model3d';
    const hasInlineTextPreview = Boolean(content && !show3dPreview);
    const hasRenderablePreview =
      hasError || show3dPreview || hasSourcePreview || hasInlineTextPreview;

    if (!hasRenderablePreview) {
      return null;
    }

    return (
      <div className="space-y-2 rounded-lg border border-black/10 bg-white/55 p-2 text-black">
        <div className="flex items-center gap-1.5 text-black">
          {hasError ? <XCircle size={12} /> : <Eye size={12} />}
          <span className="font-medium text-xs">
            {displayFilePath
              ? t('toolResponse.fileViewPath', { path: formatPath(displayFilePath) })
              : t('toolResponse.fileView')}
          </span>
        </div>
        <div className="flex flex-wrap gap-2 text-[10px] text-black/60">
          {typeof totalLines === 'number' ? <span>{totalLines} lines</span> : null}
          {isTruncated ? <span>truncated</span> : null}
          {mimeType ? <span>{mimeType}</span> : null}
        </div>
        {content && !show3dPreview ? (
          <pre className="max-h-[160px] overflow-x-auto rounded-lg border border-black/10 bg-white/55 px-3 py-2 font-mono text-[10px] text-black">
            {content.length > 1000 ? content.slice(0, 1000) + '\n...' : content}
          </pre>
        ) : sourceUrl && hasSourcePreview && !show3dPreview ? (
          <FilePreviewSurface
            filePath={filePath}
            sourceUrl={sourceUrl}
            mimeType={mimeType}
            maxHeightClassName="max-h-[240px]"
          />
        ) : null}
        {show3dPreview && filePath && (
          <Model3DPreview filePath={filePath} mimeType={mimeType} height={280} />
        )}
      </div>
    );
  }
);
FileViewResponse.displayName = 'FileViewResponse';

// p1_file action="write"
export const FileWriteResponse = memo(({ args, isError, result, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const argsPath = typeof args.file_path === 'string' ? args.file_path : undefined;
  const output = extractTypedOutput<{
    success?: boolean;
    filePath?: string;
    bytesWritten?: number;
  }>(result, _meta);
  const meta = (output as { _meta?: Record<string, unknown> } | null)?._meta;
  const metaFilePath =
    meta && typeof meta.filePath === 'string' ? (meta.filePath as string) : undefined;
  const contentItems = (output as { content?: unknown[] } | null)?.content;
  const contentText = extractContentText(contentItems);
  const rawIsError = (output as { isError?: boolean } | null)?.isError;
  const filePath = output?.filePath || metaFilePath || argsPath;
  const displayFilePath = redactSessionPathForDisplay(filePath);
  const hasError = output?.success === false || rawIsError === true || isError;
  const success = !hasError;
  const bytesWritten = output?.bytesWritten;
  return (
    <div className="space-y-1.5 rounded border border-slate-700/60 bg-slate-900/60 p-2">
      <div
        className={`flex items-center gap-1.5 ${success ? 'text-emerald-300' : 'text-rose-300'}`}
      >
        {hasError ? <XCircle size={12} /> : <File size={12} />}
        <span className="font-medium text-xs">
          {success ? t('toolResponse.fileWritten') : t('toolResponse.writeFailed')}
        </span>
      </div>
      {displayFilePath && (
        <div className="rounded border border-slate-700/60 bg-slate-950/70 px-2 py-1.5 text-[10px] text-slate-300 font-mono break-all">
          {displayFilePath}
        </div>
      )}
      <KeyValueGrid rows={[{ label: t('toolResponse.labels.bytes'), value: bytesWritten }]} />
      {contentText && (
        <pre className="px-3 py-2 rounded bg-slate-950 border border-slate-800 text-xs text-slate-300 font-mono overflow-x-auto max-h-[100px]">
          {contentText.length > 600 ? contentText.slice(0, 600) + '\n...' : contentText}
        </pre>
      )}
    </div>
  );
});
FileWriteResponse.displayName = 'FileWriteResponse';

// p1_file action="update"
export const FileUpdateResponse = memo(({ args, isError, result, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const action = typeof args.action === 'string' ? args.action.toLowerCase() : undefined;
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
  const displayFilePath = redactSessionPathForDisplay(filePath);
  const diff = output?.diff;
  const linesModified = output?.linesModified;
  const hasError = output?.success === false || rawIsError === true || isError;
  const success = !hasError;
  const isPatchAction = action === 'patch';
  return (
    <div className="space-y-1.5 rounded border border-slate-700/60 bg-slate-900/60 p-2">
      <div
        className={`flex items-center gap-1.5 ${success ? 'text-emerald-300' : 'text-rose-300'}`}
      >
        {hasError ? (
          <XCircle size={12} />
        ) : isPatchAction ? (
          <FileText size={12} className="text-sky-700" />
        ) : (
          <FileEdit size={12} />
        )}
        <span className="font-medium text-xs">
          {success ? t('toolResponse.fileUpdated') : t('toolResponse.updateFailed')}
        </span>
      </div>
      {displayFilePath && (
        <div className="rounded border border-slate-700/60 bg-slate-950/70 px-2 py-1.5 text-[10px] text-slate-300 font-mono break-all">
          {displayFilePath}
        </div>
      )}
      <KeyValueGrid rows={[{ label: t('toolResponse.labels.lines'), value: linesModified }]} />
      {diff && (
        <SplitDiffPreview
          diffText={diff.length > 2000 ? diff.slice(0, 2000) + '\n...' : diff}
          className="rounded border border-slate-800"
        />
      )}
      {!diff && contentText && (
        <pre className="px-3 py-2 rounded bg-slate-950 border border-slate-800 text-xs text-slate-300 font-mono overflow-x-auto max-h-[120px]">
          {contentText.length > 800 ? contentText.slice(0, 800) + '\n...' : contentText}
        </pre>
      )}
    </div>
  );
});
FileUpdateResponse.displayName = 'FileUpdateResponse';

// p1_file_delete
export const FileDeleteResponse = memo(({ args, isError, result, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const argsPath = typeof args.file_path === 'string' ? args.file_path : undefined;
  const output = extractTypedOutput<{ success?: boolean; filePath?: string }>(result, _meta);
  const meta = (output as { _meta?: Record<string, unknown> } | null)?._meta;
  const metaFilePath =
    meta && typeof meta.filePath === 'string' ? (meta.filePath as string) : undefined;
  const contentItems = (output as { content?: unknown[] } | null)?.content;
  const contentText = extractContentText(contentItems);
  const rawIsError = (output as { isError?: boolean } | null)?.isError;
  const filePath = output?.filePath || metaFilePath || argsPath;
  const displayFilePath = redactSessionPathForDisplay(filePath);
  const hasError = output?.success === false || rawIsError === true || isError;
  const success = !hasError;
  return (
    <div className="space-y-1.5 rounded border border-slate-700/60 bg-slate-900/60 p-2">
      <div
        className={`flex items-center gap-1.5 ${success ? 'text-emerald-300' : 'text-rose-300'}`}
      >
        {hasError ? <XCircle size={12} /> : <Trash2 size={12} />}
        <span className="font-medium text-xs">
          {success ? t('toolResponse.fileDeleted') : t('toolResponse.deleteFailed')}
        </span>
      </div>
      {displayFilePath && (
        <div className="rounded border border-slate-700/60 bg-slate-950/70 px-2 py-1.5 text-[10px] text-slate-300 font-mono break-all">
          {displayFilePath}
        </div>
      )}
      {contentText && (
        <pre className="px-3 py-2 rounded bg-slate-950 border border-slate-800 text-xs text-slate-300 font-mono overflow-x-auto max-h-[100px]">
          {contentText.length > 600 ? contentText.slice(0, 600) + '\n...' : contentText}
        </pre>
      )}
    </div>
  );
});
FileDeleteResponse.displayName = 'FileDeleteResponse';

// p1_file_image_analyze
export const FileImageAnalyzeResponse = memo(
  ({ args, isError, result, _meta }: ToolResponseProps) => {
    const { t } = useTypedTranslation();
    const argsPath = typeof args.file_path === 'string' ? args.file_path : undefined;
    const query = typeof args.query === 'string' ? args.query : undefined;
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
    // Resolve the image URL for display
    const imageUrl = filePath ? resolveSessionAssetSrc([filePath]) : null;
    return (
      <div className="space-y-2 rounded border border-slate-700/60 bg-slate-900/60 p-2">
        <div
          className={`flex items-center gap-1.5 ${success ? 'text-emerald-300' : 'text-rose-300'}`}
        >
          {hasError ? <XCircle size={12} /> : <ImageIcon size={12} />}
          <span className="font-medium text-xs">
            {success ? t('toolResponse.imageAnalyzed') : t('toolResponse.analysisFailed')}
          </span>
        </div>
        {imageUrl && (
          <div className="rounded overflow-hidden border border-slate-700/60">
            <SecureImage
              src={imageUrl}
              alt={t('toolResponse.imageAnalyzed')}
              className="w-full h-auto max-h-[150px] object-contain bg-slate-900"
            />
          </div>
        )}
        {query && (
          <div className="space-y-1">
            <div className="text-[10px] font-medium text-slate-400">
              {t('toolRequest.labels.query')}
            </div>
            <div className="rounded border border-slate-700/60 bg-slate-950/70 px-2 py-1.5 text-[11px] text-slate-200">
              {redactSessionPathsInText(query)}
            </div>
          </div>
        )}
        {displayAnalysis && (
          <div className="space-y-1">
            <div className="text-[10px] font-medium text-slate-400">
              {t('toolResponse.labels.response')}
            </div>
            <div className="rounded border border-slate-700/60 bg-slate-900/60 px-2 py-1.5 text-[11px] text-slate-300 max-h-[200px] overflow-y-auto">
              {displayAnalysis}
            </div>
          </div>
        )}
        {boundingBoxes && boundingBoxes.length > 0 && (
          <KeyValueGrid
            rows={[{ label: t('toolResponse.labels.regions'), value: boundingBoxes.length }]}
          />
        )}
      </div>
    );
  }
);
FileImageAnalyzeResponse.displayName = 'FileImageAnalyzeResponse';

// p1_file action=image_to_text
export const FileImageToTextResponse = memo(
  ({ args, isError, result, _meta }: ToolResponseProps) => {
    const { t } = useTypedTranslation();
    const argsPath = typeof args.file_path === 'string' ? args.file_path : undefined;
    const output = extractTypedOutput<{
      success?: boolean;
      filePath?: string;
      text?: string;
      elements?: unknown[];
      elementCount?: number;
      indexPath?: string;
      indexUri?: string;
    }>(result, _meta);
    const meta = (output as { _meta?: Record<string, unknown> } | null)?._meta;
    const metaFilePath =
      meta && typeof meta.filePath === 'string' ? (meta.filePath as string) : undefined;
    const contentItems = (output as { content?: unknown[] } | null)?.content;
    const contentText = extractContentText(contentItems);
    const rawIsError = (output as { isError?: boolean } | null)?.isError;
    const filePath = output?.filePath || metaFilePath || argsPath;
    const text = output?.text || contentText;
    const elements = Array.isArray(output?.elements) ? output?.elements : undefined;
    const elementCount = typeof output?.elementCount === 'number' ? output.elementCount : undefined;
    const indexPath = output?.indexPath;
    const indexUri = output?.indexUri;
    const hasError = output?.success === false || rawIsError === true || isError;
    const success = !hasError;
    const imageUrl = filePath ? resolveSessionAssetSrc([filePath]) : null;
    return (
      <div className="space-y-2 rounded border border-slate-700/60 bg-slate-900/60 p-2">
        <div
          className={`flex items-center gap-1.5 ${success ? 'text-emerald-300' : 'text-rose-300'}`}
        >
          {hasError ? <XCircle size={12} /> : <ImageIcon size={12} />}
          <span className="font-medium text-xs">
            {success ? t('toolResponse.imageTextExtracted') : t('toolResponse.ocrFailed')}
          </span>
        </div>
        {imageUrl && (
          <div className="rounded overflow-hidden border border-slate-700/60">
            <SecureImage
              src={imageUrl}
              alt={t('toolResponse.imageTextExtracted')}
              className="w-full h-auto max-h-[150px] object-contain bg-slate-900"
            />
          </div>
        )}
        <KeyValueGrid
          rows={[
            { label: t('toolResponse.labels.elements'), value: elementCount ?? elements?.length },
            {
              label: t('toolResponse.labels.index'),
              value: redactSessionPathForDisplay(indexUri || indexPath),
              mono: true,
            },
          ]}
        />
        {text && (
          <div className="space-y-1">
            <div className="text-[10px] font-medium text-slate-400">
              {t('toolResponse.labels.text')}
            </div>
            <div className="rounded border border-slate-700/60 bg-slate-900/60 px-2 py-1.5 text-[11px] text-slate-300 max-h-[200px] overflow-y-auto whitespace-pre-wrap">
              {text.length > 2000 ? text.slice(0, 2000) + '\n...' : text}
            </div>
          </div>
        )}
      </div>
    );
  }
);
FileImageToTextResponse.displayName = 'FileImageToTextResponse';

// p1_file_annotate
export const FileAnnotateResponse = memo(({ args, isError, result, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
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
  const displayArgsPath = redactSessionPathForDisplay(argsPath);
  const displayAnnotatedAssetPath = redactSessionPathForDisplay(annotatedAssetPath);
  const annotationCount = output?.annotationCount;
  const hasError = output?.success === false || rawIsError === true || isError;
  const success = !hasError;
  return (
    <div className="space-y-1.5 rounded border border-slate-700/60 bg-slate-900/60 p-2">
      <div
        className={`flex items-center gap-1.5 ${success ? 'text-emerald-300' : 'text-rose-300'}`}
      >
        {hasError ? <XCircle size={12} /> : <Pencil size={12} />}
        <span className="font-medium text-xs">
          {success ? t('toolResponse.assetAnnotated') : t('toolResponse.annotationFailed')}
        </span>
      </div>
      {displayArgsPath && (
        <div className="rounded border border-slate-700/60 bg-slate-950/70 px-2 py-1.5 text-[10px] text-slate-300 font-mono break-all">
          {displayArgsPath}
        </div>
      )}
      {label && (
        <div className="text-[10px] text-slate-300">
          {t('toolResponse.label')}: {label}
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.count'), value: annotationCount },
          { label: t('toolResponse.labels.output'), value: displayAnnotatedAssetPath, mono: true },
          { label: t('toolResponse.labels.window'), value: metaWindowId, mono: true },
        ]}
      />
      {contentText && <div className="text-[10px] text-slate-400">{contentText.slice(0, 200)}</div>}
    </div>
  );
});
FileAnnotateResponse.displayName = 'FileAnnotateResponse';

// p1_file_search
export const FileSearchResponse = memo(({ args, isError, result, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const action = typeof args.action === 'string' ? args.action.toLowerCase() : undefined;
  const argsPath = typeof args.path === 'string' ? args.path : undefined;
  const pattern = typeof args.pattern === 'string' ? args.pattern.trim() : '';
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  const filePattern = typeof args.file_pattern === 'string' ? args.file_pattern.trim() : '';
  const glob = typeof args.glob === 'string' ? args.glob.trim() : '';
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
  const displaySearchPath = redactSessionPathForDisplay(searchPath);
  const searchMode = output?.searchMode;
  const contentItems = (output as { content?: unknown[] } | null)?.content;
  const contentText = extractContentText(contentItems);
  const rawIsError = (output as { isError?: boolean } | null)?.isError;
  const hasError = output?.success === false || rawIsError === true || isError;
  const success = !hasError;
  const isPathSearch = action === 'search_paths' || searchMode === 'file';
  const isContentSearch = action === 'search_content' || searchMode === 'content';
  const searchTitle = success
    ? isContentSearch
      ? pattern || query
        ? `Content matches for "${pattern || query}"`
        : 'Content search matches'
      : isPathSearch
        ? filePattern || glob
          ? `Files matching "${filePattern || glob}"`
          : 'File path matches'
        : t('toolResponse.searchResults')
    : t('toolResponse.searchFailed');
  const displayMatches = redactSessionPathsInText(matches || contentText);
  return (
    <div
      className="space-y-2 rounded-lg border border-black/10 bg-white/55 p-2 text-black shadow-sm"
      data-testid="file-search-response-card"
    >
      <div className={`flex items-center gap-1.5 ${success ? 'text-black' : 'text-rose-600'}`}>
        {hasError ? <XCircle size={12} /> : <File size={12} />}
        <span className="font-medium text-xs">{searchTitle}</span>
      </div>
      {displaySearchPath && (
        <div className="rounded border border-black/10 bg-white/70 px-2 py-1.5 text-[10px] font-mono text-black/70 break-all">
          {displaySearchPath}
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.matches'), value: matchCount },
          { label: t('toolResponse.labels.mode'), value: searchMode },
          { label: 'Pattern', value: pattern || query || filePattern || glob },
          { label: t('toolResponse.labels.window'), value: metaWindowId, mono: true },
        ]}
      />
      {displayMatches && (
        <pre className="max-h-[120px] overflow-x-auto rounded-lg border border-black/10 bg-white/70 px-3 py-2 font-mono text-[10px] text-black">
          {displayMatches.length > 1200 ? displayMatches.slice(0, 1200) + '\n...' : displayMatches}
        </pre>
      )}
    </div>
  );
});
FileSearchResponse.displayName = 'FileSearchResponse';

// p1_file_open
export const FileOpenResponse = memo(({ args, isError, result, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const argsPath = typeof args.file_path === 'string' ? args.file_path : undefined;
  const output = extractTypedOutput<{
    success?: boolean;
    filePath?: string;
    openedWith?: string;
    extension?: string;
  }>(result, _meta);
  const meta = (output as { _meta?: Record<string, unknown> } | null)?._meta;
  const metaFilePath =
    meta && typeof meta.filePath === 'string' ? (meta.filePath as string) : undefined;
  const contentItems = (output as { content?: unknown[] } | null)?.content;
  const contentText = extractContentText(contentItems);
  const rawIsError = (output as { isError?: boolean } | null)?.isError;
  const filePath = output?.filePath || metaFilePath || argsPath;
  const displayFilePath = redactSessionPathForDisplay(filePath);
  const openedWith = output?.openedWith;
  const extension = output?.extension;
  const hasError = output?.success === false || rawIsError === true || isError;
  const success = !hasError;
  return (
    <div className="space-y-1.5 rounded border border-slate-700/60 bg-slate-900/60 p-2">
      <div
        className={`flex items-center gap-1.5 ${success ? 'text-emerald-300' : 'text-rose-300'}`}
      >
        {hasError ? <XCircle size={12} /> : <ExternalLink size={12} />}
        <span className="font-medium text-xs">
          {success ? t('toolResponse.fileOpened') : t('toolResponse.openFailed')}
        </span>
      </div>
      {displayFilePath && (
        <div className="rounded border border-slate-700/60 bg-slate-950/70 px-2 py-1.5 text-[10px] text-slate-300 font-mono break-all">
          {displayFilePath}
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.openedWith'), value: openedWith },
          { label: t('toolResponse.labels.extension'), value: extension },
        ]}
      />
      {contentText && (
        <pre className="px-3 py-2 rounded bg-slate-950 border border-slate-800 text-xs text-slate-300 font-mono overflow-x-auto max-h-[100px]">
          {contentText.length > 600 ? contentText.slice(0, 600) + '\n...' : contentText}
        </pre>
      )}
    </div>
  );
});
FileOpenResponse.displayName = 'FileOpenResponse';
