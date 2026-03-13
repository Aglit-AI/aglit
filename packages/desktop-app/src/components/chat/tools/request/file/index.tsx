/**
 * File tool request components
 */
import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import {
  ExternalLink,
  Eye,
  File,
  FileEdit,
  ImageIcon,
  Pencil,
  ShieldAlert,
  Trash2,
} from 'lucide-react';

import { resolveSessionAssetSrc } from '../../../../../utils/sessionAssetUtils';
import { SecureImage } from '../../../../shared/SecureMedia';
import { KeyValueGrid } from '../../browserPreviewUtils';
import { ToolRequestProps } from '../../shared';

function formatPath(path: string | undefined): string {
  if (!path) return '';
  // Shorten long paths
  const parts = path.split('/');
  if (parts.length > 4) {
    return '.../' + parts.slice(-3).join('/');
  }
  return path;
}

function isPreviewableImagePath(path: string | undefined): boolean {
  if (!path) return false;
  return /\.(avif|bmp|gif|heic|heif|jpe?g|png|tiff?|webp)$/i.test(path);
}

function resolvePreviewImageUrl(path: string | undefined): string | null {
  if (!path) return null;
  const resolved = resolveSessionAssetSrc([path]);
  if (resolved) return resolved;
  if (path.startsWith('/')) {
    return `file://${path}`;
  }
  return null;
}

// p1_file_view
export const FileViewRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const filePath = typeof args.file_path === 'string' ? args.file_path : undefined;
  const lineRangeStart =
    typeof args.line_range_start === 'number' ? args.line_range_start : undefined;
  const lineRangeEnd = typeof args.line_range_end === 'number' ? args.line_range_end : undefined;
  const windowId = typeof args.windowId === 'string' ? args.windowId : undefined;
  const previewImageUrl = isPreviewableImagePath(filePath)
    ? resolvePreviewImageUrl(filePath)
    : null;
  return (
    <div className="space-y-1.5 rounded border border-slate-800/70 bg-slate-900/60 p-2">
      <div className="flex flex-wrap items-center gap-1.5 text-slate-200">
        <Eye size={12} className="text-blue-400" />
        <span className="font-medium text-xs">{t('toolRequest.viewFile')}</span>
        {filePath && (
          <span className="text-[11px] font-mono text-slate-400">{formatPath(filePath)}</span>
        )}
      </div>
      {filePath && (
        <div className="rounded border border-slate-800 bg-slate-950/70 px-2 py-1.5 text-[10px] text-slate-300 font-mono break-all">
          {filePath}
        </div>
      )}
      {previewImageUrl && (
        <div className="overflow-hidden rounded border border-slate-800 bg-slate-950/70">
          <SecureImage
            src={previewImageUrl}
            alt={filePath ?? t('toolRequest.viewFile')}
            className="h-auto max-h-[160px] w-full object-contain bg-slate-900"
          />
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.start'), value: lineRangeStart },
          { label: t('toolRequest.labels.end'), value: lineRangeEnd },
          { label: t('toolRequest.labels.window'), value: windowId, mono: true },
        ]}
      />
    </div>
  );
});
FileViewRequest.displayName = 'FileViewRequest';

// p1_file_write
export const FileWriteRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const filePath = typeof args.file_path === 'string' ? args.file_path : undefined;
  const content = typeof args.content === 'string' ? args.content : undefined;
  const overwrite = typeof args.overwrite === 'boolean' ? args.overwrite : undefined;
  const windowId = typeof args.windowId === 'string' ? args.windowId : undefined;
  return (
    <div className="space-y-1.5 rounded border border-slate-700/60 bg-slate-900/60 p-2">
      <div className="flex flex-wrap items-center gap-1.5 text-slate-200">
        <File size={12} className="text-slate-400" />
        <span className="font-medium text-xs">{t('toolRequest.writeFile')}</span>
        {filePath && (
          <span className="text-[11px] font-mono text-slate-400">{formatPath(filePath)}</span>
        )}
      </div>
      {filePath && (
        <div className="rounded border border-slate-700/60 bg-slate-950/70 px-2 py-1.5 text-[10px] text-slate-300 font-mono break-all">
          {filePath}
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.overwrite'), value: overwrite },
          { label: t('toolRequest.labels.chars'), value: content ? content.length : undefined },
          { label: t('toolRequest.labels.window'), value: windowId, mono: true },
        ]}
      />
      {content && (
        <pre className="px-3 py-2 rounded bg-slate-950 border border-slate-800 text-xs text-slate-300 font-mono overflow-x-auto max-h-[100px]">
          {content.length > 400 ? content.slice(0, 400) + '\n...' : content}
        </pre>
      )}
    </div>
  );
});
FileWriteRequest.displayName = 'FileWriteRequest';

// p1_file_update
export const FileUpdateRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const filePath = typeof args.file_path === 'string' ? args.file_path : undefined;
  const content = typeof args.content === 'string' ? args.content : undefined;
  const patchText = typeof args.patch === 'string' ? args.patch : undefined;
  const mode =
    typeof args.mode === 'string'
      ? args.mode
      : typeof args.action === 'string' && args.action === 'patch'
        ? 'patch'
        : undefined;
  const startLine = typeof args.start_line === 'number' ? args.start_line : undefined;
  const endLine = typeof args.end_line === 'number' ? args.end_line : undefined;
  const lineNumbers = Array.isArray(args.line_numbers) ? args.line_numbers : undefined;
  const windowId = typeof args.windowId === 'string' ? args.windowId : undefined;
  const lineNumbersDisplay =
    lineNumbers && lineNumbers.length > 0
      ? lineNumbers
          .slice(0, 8)
          .map(item => String(item))
          .join(', ')
      : undefined;
  return (
    <div className="space-y-1.5 rounded border border-slate-700/60 bg-slate-900/60 p-2">
      <div className="flex flex-wrap items-center gap-1.5 text-slate-200">
        <FileEdit size={12} className="text-slate-400" />
        <span className="font-medium text-xs">
          {t('toolRequest.updateFile')} {mode ? `(${mode})` : ''}
        </span>
        {filePath && (
          <span className="text-[11px] font-mono text-slate-400">{formatPath(filePath)}</span>
        )}
      </div>
      {filePath && (
        <div className="rounded border border-slate-700/60 bg-slate-950/70 px-2 py-1.5 text-[10px] text-slate-300 font-mono break-all">
          {filePath}
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.mode'), value: mode },
          { label: t('toolRequest.labels.start'), value: startLine },
          { label: t('toolRequest.labels.end'), value: endLine },
          { label: t('toolRequest.labels.lines'), value: lineNumbersDisplay },
          {
            label: t('toolRequest.labels.chars'),
            value: content ? content.length : patchText ? patchText.length : undefined,
          },
          { label: t('toolRequest.labels.window'), value: windowId, mono: true },
        ]}
      />
      {(content || patchText) && (
        <pre className="px-3 py-2 rounded bg-slate-950 border border-slate-800 text-xs text-slate-300 font-mono overflow-x-auto max-h-[100px]">
          {(content || patchText)!.length > 400
            ? (content || patchText)!.slice(0, 400) + '\n...'
            : content || patchText}
        </pre>
      )}
    </div>
  );
});
FileUpdateRequest.displayName = 'FileUpdateRequest';

// p1_file_delete
export const FileDeleteRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const filePath = typeof args.file_path === 'string' ? args.file_path : undefined;
  const windowId = typeof args.windowId === 'string' ? args.windowId : undefined;
  return (
    <div className="space-y-1.5 rounded border border-slate-700/60 bg-slate-900/60 p-2">
      <div className="flex flex-wrap items-center gap-1.5 text-slate-200">
        <Trash2 size={12} className="text-slate-400" />
        <span className="font-medium text-xs">{t('toolRequest.deleteFile')}</span>
        {filePath && (
          <span className="text-[11px] font-mono text-slate-400">{formatPath(filePath)}</span>
        )}
      </div>
      {filePath && (
        <div className="rounded border border-slate-700/60 bg-slate-950/70 px-2 py-1.5 text-[10px] text-slate-300 font-mono break-all">
          {filePath}
        </div>
      )}
      <KeyValueGrid
        rows={[{ label: t('toolRequest.labels.window'), value: windowId, mono: true }]}
      />
    </div>
  );
});
FileDeleteRequest.displayName = 'FileDeleteRequest';

// p1_file_image_analyze
export const FileImageAnalyzeRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const filePath = typeof args.file_path === 'string' ? args.file_path : undefined;
  const query = typeof args.query === 'string' ? args.query : undefined;
  const imageUrl = resolvePreviewImageUrl(filePath);
  return (
    <div className="space-y-1.5 rounded border border-slate-700/60 bg-slate-900/60 p-1.5">
      <div className="flex flex-wrap items-center gap-1 text-slate-200">
        <ImageIcon size={10} className="text-slate-400" />
        <span className="font-medium text-[10px]">{t('toolRequest.analyzeImage')}</span>
      </div>
      {imageUrl && (
        <div className="rounded overflow-hidden border border-slate-700/60">
          <SecureImage
            src={imageUrl}
            alt={t('toolRequest.analyzeImage')}
            className="w-full h-auto max-h-[120px] object-contain bg-slate-900"
          />
        </div>
      )}
      {query && <div className="text-[9px] text-slate-400 line-clamp-2">{query}</div>}
    </div>
  );
});
FileImageAnalyzeRequest.displayName = 'FileImageAnalyzeRequest';

// p1_file action=image_to_text
export const FileImageToTextRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const filePath = typeof args.file_path === 'string' ? args.file_path : undefined;
  const imageUrl = resolvePreviewImageUrl(filePath);
  return (
    <div className="space-y-1.5 rounded border border-slate-700/60 bg-slate-900/60 p-1.5">
      <div className="flex flex-wrap items-center gap-1 text-slate-200">
        <ImageIcon size={10} className="text-slate-400" />
        <span className="font-medium text-[10px]">{t('toolRequest.imageToText')}</span>
      </div>
      {imageUrl && (
        <div className="rounded overflow-hidden border border-slate-700/60">
          <SecureImage
            src={imageUrl}
            alt={t('toolRequest.imageToText')}
            className="w-full h-auto max-h-[120px] object-contain bg-slate-900"
          />
        </div>
      )}
    </div>
  );
});
FileImageToTextRequest.displayName = 'FileImageToTextRequest';

// p1_file_annotate
export const FileAnnotateRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const assetPath = typeof args.assetPath === 'string' ? args.assetPath : undefined;
  const label = typeof args.label === 'string' ? args.label : undefined;
  const boundingBox =
    args.boundingBox && typeof args.boundingBox === 'object'
      ? (args.boundingBox as Record<string, unknown>)
      : undefined;
  const imageAnnotations = Array.isArray(args.imageAnnotations) ? args.imageAnnotations : undefined;
  const textSpans = Array.isArray(args.textSpans) ? args.textSpans : undefined;
  const windowId = typeof args.windowId === 'string' ? args.windowId : undefined;
  return (
    <div className="space-y-1.5 rounded border border-slate-700/60 bg-slate-900/60 p-2">
      <div className="flex flex-wrap items-center gap-1.5 text-slate-200">
        <Pencil size={12} className="text-slate-400" />
        <span className="font-medium text-xs">{t('toolRequest.annotateAsset')}</span>
        {assetPath && (
          <span className="text-[11px] font-mono text-slate-400">{formatPath(assetPath)}</span>
        )}
      </div>
      {assetPath && (
        <div className="rounded border border-slate-700/60 bg-slate-950/70 px-2 py-1.5 text-[10px] text-slate-300 font-mono break-all">
          {assetPath}
        </div>
      )}
      {label && (
        <div className="text-[10px] text-slate-300">
          {t('toolResponse.labels.name')}: {label}
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.box'), value: boundingBox ? 'Defined' : undefined },
          {
            label: t('toolRequest.labels.regions'),
            value: imageAnnotations ? imageAnnotations.length : undefined,
          },
          { label: t('toolRequest.labels.spans'), value: textSpans ? textSpans.length : undefined },
          { label: t('toolRequest.labels.window'), value: windowId, mono: true },
        ]}
      />
    </div>
  );
});
FileAnnotateRequest.displayName = 'FileAnnotateRequest';

// p1_file_search
export const FileSearchRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const pattern = typeof args.pattern === 'string' ? args.pattern : undefined;
  const filePattern = typeof args.file_pattern === 'string' ? args.file_pattern : undefined;
  const path = typeof args.path === 'string' ? args.path : undefined;
  const glob = typeof args.glob === 'string' ? args.glob : undefined;
  const type = typeof args.type === 'string' ? args.type : undefined;
  const caseSensitive = typeof args.case_sensitive === 'boolean' ? args.case_sensitive : undefined;
  const maxResults = typeof args.max_results === 'number' ? args.max_results : undefined;
  const contextLines = typeof args.context_lines === 'number' ? args.context_lines : undefined;
  const hidden = typeof args.hidden === 'boolean' ? args.hidden : undefined;
  const windowId = typeof args.windowId === 'string' ? args.windowId : undefined;
  return (
    <div className="space-y-1.5 rounded border border-slate-800/70 bg-slate-900/60 p-2">
      <div className="flex flex-wrap items-center gap-1.5 text-slate-200">
        <File size={12} className="text-slate-400" />
        <span className="font-medium text-xs">{t('toolRequest.searchFiles')}</span>
        {path && <span className="text-[11px] font-mono text-slate-400">{path}</span>}
      </div>
      {pattern && (
        <div className="rounded border border-slate-800 bg-slate-950/70 px-2 py-1.5 text-[10px] text-slate-300 font-mono break-all">
          {pattern}
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.path'), value: path, mono: true },
          { label: t('toolRequest.labels.file'), value: filePattern, mono: true },
          { label: t('toolRequest.labels.glob'), value: glob, mono: true },
          { label: t('toolRequest.labels.type'), value: type },
          { label: t('toolRequest.labels.case'), value: caseSensitive },
          { label: t('toolRequest.labels.max'), value: maxResults },
          { label: t('toolRequest.labels.context'), value: contextLines },
          { label: t('toolRequest.labels.hidden'), value: hidden },
          { label: t('toolRequest.labels.window'), value: windowId, mono: true },
        ]}
      />
    </div>
  );
});
FileSearchRequest.displayName = 'FileSearchRequest';

// p1_file_open
export const FileOpenRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const filePath = typeof args.file_path === 'string' ? args.file_path : undefined;
  const windowId = typeof args.windowId === 'string' ? args.windowId : undefined;
  return (
    <div className="space-y-1.5 rounded border border-amber-500/40 bg-amber-500/5 p-2">
      <div className="flex flex-wrap items-center gap-1.5 text-slate-200">
        <ExternalLink size={12} className="text-amber-400" />
        <span className="font-medium text-xs">{t('toolRequest.openFile')}</span>
        {filePath && (
          <span className="text-[11px] font-mono text-slate-400">{formatPath(filePath)}</span>
        )}
      </div>
      {filePath && (
        <div className="rounded border border-slate-700/60 bg-slate-950/70 px-2 py-1.5 text-[10px] text-slate-300 font-mono break-all">
          {filePath}
        </div>
      )}
      {/* Security Warning */}
      <div className="rounded border border-rose-500/50 bg-rose-500/10 px-2 py-1.5">
        <div className="flex items-start gap-1.5">
          <ShieldAlert size={12} className="mt-0.5 flex-shrink-0 text-rose-400" />
          <div>
            <div className="text-[10px] font-semibold text-rose-300">
              {t('toolRequest.securityWarning')}
            </div>
            <p className="mt-0.5 text-[10px] text-rose-200/80">
              {t('toolRequest.openFileWarning')}
            </p>
          </div>
        </div>
      </div>
      <KeyValueGrid
        rows={[{ label: t('toolRequest.labels.window'), value: windowId, mono: true }]}
      />
    </div>
  );
});
FileOpenRequest.displayName = 'FileOpenRequest';
