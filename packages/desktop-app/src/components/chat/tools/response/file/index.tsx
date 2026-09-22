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
  Trash2,
  XCircle,
} from 'lucide-react';

import { SecureImage } from '../../../../shared/SecureMedia';
import {
  SplitDiffPreview,
  extractPatchFilePath,
  sanitizeDiffDisplayText,
} from '../../../live-stream/SplitDiffPreview';
import { FilePreviewSurface, inferPreviewKind } from '../../../shared/FilePreviewSurface';
import { useIsTimelineToolPreview } from '../../../tool-previews/TimelineToolPreviewContext';
import { KeyValueGrid } from '../../browserPreviewUtils';
import { ToolPreviewHeader } from '../../components/ToolPreviewHeader';
import { redactSessionPathForDisplay, redactSessionPathsInText } from '../../filePathPrivacy';
import { ToolResponseProps, extractTypedOutput } from '../../shared';
import { Model3DPreview } from './Model3DPreview';

function formatPath(path: string | undefined): string {
  const redactedPath = sanitizeDiffDisplayText(redactSessionPathForDisplay(path) ?? '').trim();
  if (!redactedPath) return '';
  const parts = redactedPath.split('/');
  if (parts.length > 4) {
    return '.../' + parts.slice(-3).join('/');
  }
  return redactedPath;
}

const FilePathLabel = ({ filePath }: { filePath?: string }) => {
  const label = formatPath(filePath);
  if (!label) return null;
  return (
    <div
      className="truncate font-mono text-[11px] text-neutral-700"
      title={sanitizeDiffDisplayText(redactSessionPathForDisplay(filePath) ?? '')}
    >
      {label}
    </div>
  );
};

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

function extractSearchPreviewLines(value: string | null | undefined): string[] {
  if (!value?.trim()) return [];
  let displayValue = value.trim();
  try {
    const parsed = JSON.parse(displayValue) as Record<string, unknown>;
    const nested = parsed.matches ?? parsed.output ?? parsed.text;
    if (typeof nested === 'string') displayValue = nested;
  } catch {
    // Human-readable search output is already the preferred format.
  }
  return displayValue
    .split('\n')
    .map(line => line.trim())
    .filter(
      line =>
        line.length > 0 &&
        !line.startsWith('[Tool Execution ID:') &&
        !/^Found \d+ (?:matches|files)/iu.test(line) &&
        !/^(?:[{},]|\[|\])+$/u.test(line)
    )
    .slice(0, 6);
}

// p1_file_view
export const FileViewResponse = memo(
  ({ args, isError, result, _meta, sessionId }: ToolResponseProps) => {
    const { t } = useTypedTranslation();
    const isTimelinePreview = useIsTimelineToolPreview();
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

    if (!hasRenderablePreview && !displayFilePath) {
      return null;
    }

    return (
      <div className="min-w-0 space-y-2 text-foreground">
        <ToolPreviewHeader
          icon={hasError ? <XCircle size={12} /> : <Eye size={12} />}
          title={t('toolResponse.fileView')}
        />
        <FilePathLabel filePath={displayFilePath} />
        <div
          className={`${isTimelinePreview ? 'hidden' : 'flex'} flex-wrap gap-2 text-[10px] text-muted-foreground`}
        >
          {typeof totalLines === 'number' ? <span>{totalLines} lines</span> : null}
          {isTruncated ? <span>truncated</span> : null}
          {mimeType ? <span>{mimeType}</span> : null}
        </div>
        {sourceUrl && hasSourcePreview && !show3dPreview ? (
          <FilePreviewSurface
            filePath={filePath}
            sourceUrl={sourceUrl}
            mimeType={mimeType}
            maxHeightClassName="max-h-[240px]"
          />
        ) : content && !show3dPreview ? (
          <pre
            className={`${isTimelinePreview ? 'h-[96px]' : 'max-h-[160px]'} w-full min-w-0 overflow-auto rounded-lg bg-muted/35 px-3 py-2 font-mono text-[10px] text-foreground`}
          >
            {content.length > 1000 ? content.slice(0, 1000) + '\n...' : content}
          </pre>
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
    <div className="flex min-w-0 flex-col gap-1 py-1 text-neutral-900">
      <ToolPreviewHeader
        icon={hasError ? <XCircle size={12} /> : <File size={12} />}
        title={success ? t('toolResponse.fileWritten') : t('toolResponse.writeFailed')}
      />
      <FilePathLabel filePath={displayFilePath} />
      <KeyValueGrid rows={[{ label: t('toolResponse.labels.bytes'), value: bytesWritten }]} />
      {contentText && (
        <pre className="max-h-[100px] overflow-x-auto rounded border border-border/70 bg-muted/40 px-3 py-2 font-mono text-xs text-foreground">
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
  const rawPatch = typeof args.patch === 'string' ? args.patch : undefined;
  const diff = output?.diff ?? rawPatch;
  const filePath = output?.filePath || metaFilePath || argsPath || extractPatchFilePath(diff);
  const displayFilePath = redactSessionPathForDisplay(filePath);
  const linesModified = output?.linesModified;
  const hasError = output?.success === false || rawIsError === true || isError;
  const success = !hasError;
  const isPatchAction = action === 'patch';
  return (
    <div className="flex min-w-0 flex-col gap-1 py-1 text-neutral-900">
      <ToolPreviewHeader
        icon={
          hasError ? (
            <XCircle size={12} />
          ) : isPatchAction ? (
            <FileText size={12} />
          ) : (
            <FileEdit size={12} />
          )
        }
        title={success ? t('toolResponse.fileUpdated') : t('toolResponse.updateFailed')}
      />
      <FilePathLabel filePath={displayFilePath} />
      <KeyValueGrid rows={[{ label: t('toolResponse.labels.lines'), value: linesModified }]} />
      {diff && (
        <SplitDiffPreview
          diffText={diff.length > 2000 ? diff.slice(0, 2000) + '\n...' : diff}
          className="rounded border border-border/60"
        />
      )}
      {!diff && contentText && (
        <pre className="max-h-[120px] overflow-x-auto rounded border border-border/70 bg-muted/40 px-3 py-2 font-mono text-xs text-foreground">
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
    <div className="flex min-w-0 flex-col gap-1 py-1 text-neutral-900">
      <ToolPreviewHeader
        icon={hasError ? <XCircle size={12} /> : <Trash2 size={12} />}
        title={success ? t('toolResponse.fileDeleted') : t('toolResponse.deleteFailed')}
      />
      <FilePathLabel filePath={displayFilePath} />
      {contentText && (
        <pre className="max-h-[100px] overflow-x-auto rounded border border-border/70 bg-muted/40 px-3 py-2 font-mono text-xs text-foreground">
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
      <div className="flex min-w-0 flex-col gap-1.5 py-1 text-neutral-900">
        <div className="flex items-center gap-1.5 text-neutral-950">
          {hasError ? <XCircle size={12} /> : <ImageIcon size={12} />}
          <span className="font-medium text-xs">
            {success ? t('toolResponse.imageAnalyzed') : t('toolResponse.analysisFailed')}
          </span>
        </div>
        {imageUrl && (
          <div className="overflow-hidden rounded-md border border-neutral-200">
            <SecureImage
              src={imageUrl}
              alt={t('toolResponse.imageAnalyzed')}
              className="h-auto max-h-[150px] w-full bg-neutral-50 object-contain"
            />
          </div>
        )}
        {query && (
          <div className="space-y-1">
            <div className="text-[10px] font-medium text-neutral-500">
              {t('toolRequest.labels.query')}
            </div>
            <div className="rounded-md border border-neutral-200 bg-neutral-50 px-2 py-1.5 text-[11px] text-neutral-700">
              {redactSessionPathsInText(query)}
            </div>
          </div>
        )}
        {displayAnalysis && (
          <div className="space-y-1">
            <div className="text-[10px] font-medium text-neutral-500">
              {t('toolResponse.labels.response')}
            </div>
            <div className="max-h-[200px] overflow-y-auto rounded-md border border-neutral-200 bg-neutral-50 px-2 py-1.5 text-[11px] text-neutral-700">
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
      <div className="flex min-w-0 flex-col gap-1.5 py-1 text-neutral-900">
        <div className="flex items-center gap-1.5 text-neutral-950">
          {hasError ? <XCircle size={12} /> : <ImageIcon size={12} />}
          <span className="font-medium text-xs">
            {success ? t('toolResponse.imageTextExtracted') : t('toolResponse.ocrFailed')}
          </span>
        </div>
        {imageUrl && (
          <div className="overflow-hidden rounded-md border border-neutral-200">
            <SecureImage
              src={imageUrl}
              alt={t('toolResponse.imageTextExtracted')}
              className="h-auto max-h-[150px] w-full bg-neutral-50 object-contain"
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
            <div className="text-[10px] font-medium text-neutral-500">
              {t('toolResponse.labels.text')}
            </div>
            <div className="max-h-[200px] overflow-y-auto rounded-md border border-neutral-200 bg-neutral-50 px-2 py-1.5 text-[11px] text-neutral-700 whitespace-pre-wrap">
              {text.length > 2000 ? text.slice(0, 2000) + '\n...' : text}
            </div>
          </div>
        )}
      </div>
    );
  }
);
FileImageToTextResponse.displayName = 'FileImageToTextResponse';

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
    resultCount?: number;
    searchPath?: string;
    searchMode?: string;
    files?: string[];
  }>(result, _meta);
  const resultRecord =
    result && typeof result === 'object' && !Array.isArray(result)
      ? (result as Record<string, unknown>)
      : null;
  const resultMeta =
    resultRecord?._meta && typeof resultRecord._meta === 'object'
      ? (resultRecord._meta as Record<string, unknown>)
      : null;
  const resultMetadata =
    resultRecord?.metadata && typeof resultRecord.metadata === 'object'
      ? (resultRecord.metadata as Record<string, unknown>)
      : null;
  const matches =
    output?.matches ??
    (typeof resultMetadata?.matches === 'string' ? resultMetadata.matches : undefined);
  const matchCount =
    output?.matchCount ??
    output?.resultCount ??
    (typeof resultMetadata?.matchCount === 'number' ? resultMetadata.matchCount : undefined) ??
    (typeof resultMeta?.resultCount === 'number' ? resultMeta.resultCount : undefined);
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
  const fileResults = [output?.files, resultMeta?.files].find(Array.isArray) as
    | unknown[]
    | undefined;
  const previewLines = fileResults
    ? fileResults
        .filter((file): file is string => typeof file === 'string' && file.trim().length > 0)
        .slice(0, 8)
        .map(file => redactSessionPathsInText(file) ?? file)
    : extractSearchPreviewLines(displayMatches).slice(0, 8);
  const subject = pattern || query || filePattern || glob;
  const resultLabel =
    typeof matchCount === 'number'
      ? `${matchCount} ${isContentSearch ? 'match' : 'file'}${matchCount === 1 ? '' : 's'} found`
      : searchTitle;
  return (
    <div
      className="flex min-w-0 flex-col gap-1.5 py-1 text-black"
      data-testid="file-search-response-card"
    >
      <ToolPreviewHeader
        icon={hasError ? <XCircle size={12} /> : <File size={12} />}
        title={hasError ? searchTitle : resultLabel}
        tone={hasError ? 'error' : 'default'}
      />
      {subject || displaySearchPath ? (
        <div className="truncate text-[10px] text-black/55">
          {subject ? `“${subject}”` : ''}
          {subject && displaySearchPath ? ' in ' : ''}
          {displaySearchPath}
        </div>
      ) : null}
      {previewLines.length > 0 ? (
        <ul
          className="min-w-0 space-y-0.5 border-t border-black/10 pt-1 font-mono text-[9px] leading-tight text-black/75"
          data-testid="file-search-result-list"
        >
          {previewLines.map((line, index) => (
            <li key={`${line}-${index}`} className="flex min-w-0 items-center gap-1">
              <File size={10} className="shrink-0 text-black/45" />
              <span className="truncate" title={line}>
                {line}
              </span>
            </li>
          ))}
          {typeof matchCount === 'number' && matchCount > previewLines.length ? (
            <li className="pl-3.5 text-black/45">+{matchCount - previewLines.length} more</li>
          ) : null}
        </ul>
      ) : null}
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
    <div className="flex min-w-0 flex-col gap-1 py-1 text-neutral-900">
      <div className="flex items-center gap-1.5 text-neutral-950">
        {hasError ? <XCircle size={12} /> : <ExternalLink size={12} />}
        <span className="font-medium text-xs">
          {success ? t('toolResponse.fileOpened') : t('toolResponse.openFailed')}
        </span>
      </div>
      <FilePathLabel filePath={displayFilePath} />
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.openedWith'), value: openedWith },
          { label: t('toolResponse.labels.extension'), value: extension },
        ]}
      />
      {contentText ? (
        <pre className="max-h-[100px] overflow-x-auto rounded-md border border-neutral-200 bg-neutral-50 px-2 py-1.5 font-mono text-[11px] text-neutral-700">
          {contentText.length > 600 ? contentText.slice(0, 600) + '\n...' : contentText}
        </pre>
      ) : null}
    </div>
  );
});
FileOpenResponse.displayName = 'FileOpenResponse';
