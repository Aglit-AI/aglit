/**
 * File tool request components
 */
import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { Eye, File, FileEdit, ImageIcon, Pencil, Trash2 } from 'lucide-react';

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

// p1_file_view
export const FileViewRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const filePath = typeof args.file_path === 'string' ? args.file_path : undefined;
  const lineRangeStart =
    typeof args.line_range_start === 'number' ? args.line_range_start : undefined;
  const lineRangeEnd = typeof args.line_range_end === 'number' ? args.line_range_end : undefined;
  const windowId = typeof args.windowId === 'string' ? args.windowId : undefined;
  const reason = args.x_aglit_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5 rounded border border-slate-800/70 bg-slate-900/60 p-2">
      <div className="flex flex-wrap items-center gap-1.5 text-slate-200">
        <Eye size={12} className="text-blue-400" />
        <span className="font-medium text-xs">{t('toolRequest.viewFile')}</span>
        {filePath && (
          <span className="text-[11px] font-mono text-slate-400">{formatPath(filePath)}</span>
        )}
      </div>
      {reason && <div className="text-[10px] text-slate-500 italic">{reason}</div>}
      {filePath && (
        <div className="rounded border border-slate-800 bg-slate-950/70 px-2 py-1.5 text-[10px] text-slate-300 font-mono break-all">
          {filePath}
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
  const reason = args.x_aglit_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5 rounded border border-emerald-900/60 bg-emerald-950/20 p-2">
      <div className="flex flex-wrap items-center gap-1.5 text-emerald-200">
        <File size={12} />
        <span className="font-medium text-xs">{t('toolRequest.writeFile')}</span>
        {filePath && (
          <span className="text-[11px] font-mono text-emerald-200/70">{formatPath(filePath)}</span>
        )}
      </div>
      {reason && <div className="text-[10px] text-slate-500 italic">{reason}</div>}
      {filePath && (
        <div className="rounded border border-emerald-900/60 bg-emerald-950/30 px-2 py-1.5 text-[10px] text-emerald-100/80 font-mono break-all">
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
        <pre className="px-3 py-2 rounded bg-slate-950 border border-emerald-900/40 text-xs text-emerald-50/80 font-mono overflow-x-auto max-h-[100px]">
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
  const mode = typeof args.mode === 'string' ? args.mode : undefined;
  const startLine = typeof args.start_line === 'number' ? args.start_line : undefined;
  const endLine = typeof args.end_line === 'number' ? args.end_line : undefined;
  const lineNumbers = Array.isArray(args.line_numbers) ? args.line_numbers : undefined;
  const windowId = typeof args.windowId === 'string' ? args.windowId : undefined;
  const reason = args.x_aglit_tool_reason as string | undefined;
  const lineNumbersDisplay =
    lineNumbers && lineNumbers.length > 0
      ? lineNumbers
          .slice(0, 8)
          .map(item => String(item))
          .join(', ')
      : undefined;
  return (
    <div className="space-y-1.5 rounded border border-amber-900/60 bg-amber-950/20 p-2">
      <div className="flex flex-wrap items-center gap-1.5 text-amber-200">
        <FileEdit size={12} />
        <span className="font-medium text-xs">
          {t('toolRequest.updateFile')} {mode ? `(${mode})` : ''}
        </span>
        {filePath && (
          <span className="text-[11px] font-mono text-amber-200/70">{formatPath(filePath)}</span>
        )}
      </div>
      {reason && <div className="text-[10px] text-slate-500 italic">{reason}</div>}
      {filePath && (
        <div className="rounded border border-amber-900/60 bg-amber-950/30 px-2 py-1.5 text-[10px] text-amber-100/80 font-mono break-all">
          {filePath}
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.mode'), value: mode },
          { label: t('toolRequest.labels.start'), value: startLine },
          { label: t('toolRequest.labels.end'), value: endLine },
          { label: t('toolRequest.labels.lines'), value: lineNumbersDisplay },
          { label: t('toolRequest.labels.chars'), value: content ? content.length : undefined },
          { label: t('toolRequest.labels.window'), value: windowId, mono: true },
        ]}
      />
      {content && (
        <pre className="px-3 py-2 rounded bg-slate-950 border border-amber-900/40 text-xs text-amber-50/80 font-mono overflow-x-auto max-h-[100px]">
          {content.length > 400 ? content.slice(0, 400) + '\n...' : content}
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
  const reason = args.x_aglit_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5 rounded border border-rose-900/60 bg-rose-950/20 p-2">
      <div className="flex flex-wrap items-center gap-1.5 text-rose-200">
        <Trash2 size={12} />
        <span className="font-medium text-xs">{t('toolRequest.deleteFile')}</span>
        {filePath && (
          <span className="text-[11px] font-mono text-rose-200/70">{formatPath(filePath)}</span>
        )}
      </div>
      {reason && <div className="text-[10px] text-slate-500 italic">{reason}</div>}
      {filePath && (
        <div className="rounded border border-rose-900/60 bg-rose-950/30 px-2 py-1.5 text-[10px] text-rose-100/80 font-mono break-all">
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
  const provider = typeof args.provider === 'string' ? args.provider : undefined;
  const model = typeof args.model === 'string' ? args.model : undefined;
  const windowId = typeof args.windowId === 'string' ? args.windowId : undefined;
  const reason = args.x_aglit_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5 rounded border border-purple-900/60 bg-purple-950/20 p-2">
      <div className="flex flex-wrap items-center gap-1.5 text-purple-200">
        <ImageIcon size={12} />
        <span className="font-medium text-xs">{t('toolRequest.analyzeImage')}</span>
        {filePath && (
          <span className="text-[11px] font-mono text-purple-200/70">{formatPath(filePath)}</span>
        )}
      </div>
      {reason && <div className="text-[10px] text-slate-500 italic">{reason}</div>}
      {filePath && (
        <div className="rounded border border-purple-900/60 bg-purple-950/30 px-2 py-1.5 text-[10px] text-purple-100/80 font-mono break-all">
          {filePath}
        </div>
      )}
      {query && (
        <div className="text-[10px] text-slate-300">
          {t('toolRequest.labels.query')}: {query}
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.provider'), value: provider },
          { label: t('toolRequest.labels.model'), value: model },
          { label: t('toolRequest.labels.window'), value: windowId, mono: true },
        ]}
      />
    </div>
  );
});
FileImageAnalyzeRequest.displayName = 'FileImageAnalyzeRequest';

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
  const reason = args.x_aglit_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5 rounded border border-blue-900/60 bg-blue-950/20 p-2">
      <div className="flex flex-wrap items-center gap-1.5 text-blue-200">
        <Pencil size={12} />
        <span className="font-medium text-xs">{t('toolRequest.annotateAsset')}</span>
        {assetPath && (
          <span className="text-[11px] font-mono text-blue-200/70">{formatPath(assetPath)}</span>
        )}
      </div>
      {reason && <div className="text-[10px] text-slate-500 italic">{reason}</div>}
      {assetPath && (
        <div className="rounded border border-blue-900/60 bg-blue-950/30 px-2 py-1.5 text-[10px] text-blue-100/80 font-mono break-all">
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
  const reason = args.x_aglit_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5 rounded border border-slate-800/70 bg-slate-900/60 p-2">
      <div className="flex flex-wrap items-center gap-1.5 text-slate-200">
        <File size={12} className="text-slate-400" />
        <span className="font-medium text-xs">{t('toolRequest.searchFiles')}</span>
        {path && <span className="text-[11px] font-mono text-slate-400">{path}</span>}
      </div>
      {reason && <div className="text-[10px] text-slate-500 italic">{reason}</div>}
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
