/**
 * File tool request components
 */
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
  const filePath = typeof args.file_path === 'string' ? args.file_path : undefined;
  const lineRangeStart =
    typeof args.line_range_start === 'number' ? args.line_range_start : undefined;
  const lineRangeEnd = typeof args.line_range_end === 'number' ? args.line_range_end : undefined;
  const windowId = typeof args.windowId === 'string' ? args.windowId : undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-slate-800/70 bg-slate-900/60 p-3">
      <div className="flex flex-wrap items-center gap-2 text-slate-200">
        <Eye size={14} className="text-blue-400" />
        <span className="font-medium text-sm">View File</span>
        {filePath && (
          <span className="text-[11px] font-mono text-slate-400">{formatPath(filePath)}</span>
        )}
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {filePath && (
        <div className="rounded-md border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs text-slate-300 font-mono break-all">
          {filePath}
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: 'Start', value: lineRangeStart },
          { label: 'End', value: lineRangeEnd },
          { label: 'Window', value: windowId, mono: true },
        ]}
      />
    </div>
  );
});
FileViewRequest.displayName = 'FileViewRequest';

// p1_file_write
export const FileWriteRequest = memo(({ args }: ToolRequestProps) => {
  const filePath = typeof args.file_path === 'string' ? args.file_path : undefined;
  const content = typeof args.content === 'string' ? args.content : undefined;
  const overwrite = typeof args.overwrite === 'boolean' ? args.overwrite : undefined;
  const windowId = typeof args.windowId === 'string' ? args.windowId : undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-emerald-900/60 bg-emerald-950/20 p-3">
      <div className="flex flex-wrap items-center gap-2 text-emerald-200">
        <File size={14} />
        <span className="font-medium text-sm">Write File</span>
        {filePath && (
          <span className="text-[11px] font-mono text-emerald-200/70">
            {formatPath(filePath)}
          </span>
        )}
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {filePath && (
        <div className="rounded-md border border-emerald-900/60 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-100/80 font-mono break-all">
          {filePath}
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: 'Overwrite', value: overwrite },
          { label: 'Chars', value: content ? content.length : undefined },
          { label: 'Window', value: windowId, mono: true },
        ]}
      />
      {content && (
        <pre className="px-3 py-2 rounded bg-slate-950 border border-emerald-900/40 text-xs text-emerald-50/80 font-mono overflow-x-auto max-h-[160px]">
          {content.length > 400 ? content.slice(0, 400) + '\n...' : content}
        </pre>
      )}
    </div>
  );
});
FileWriteRequest.displayName = 'FileWriteRequest';

// p1_file_update
export const FileUpdateRequest = memo(({ args }: ToolRequestProps) => {
  const filePath = typeof args.file_path === 'string' ? args.file_path : undefined;
  const content = typeof args.content === 'string' ? args.content : undefined;
  const mode = typeof args.mode === 'string' ? args.mode : undefined;
  const startLine = typeof args.start_line === 'number' ? args.start_line : undefined;
  const endLine = typeof args.end_line === 'number' ? args.end_line : undefined;
  const lineNumbers = Array.isArray(args.line_numbers) ? args.line_numbers : undefined;
  const windowId = typeof args.windowId === 'string' ? args.windowId : undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  const lineNumbersDisplay =
    lineNumbers && lineNumbers.length > 0
      ? lineNumbers.slice(0, 8).map(item => String(item)).join(', ')
      : undefined;
  return (
    <div className="space-y-3 rounded-lg border border-amber-900/60 bg-amber-950/20 p-3">
      <div className="flex flex-wrap items-center gap-2 text-amber-200">
        <FileEdit size={14} />
        <span className="font-medium text-sm">Update File {mode ? `(${mode})` : ''}</span>
        {filePath && (
          <span className="text-[11px] font-mono text-amber-200/70">
            {formatPath(filePath)}
          </span>
        )}
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {filePath && (
        <div className="rounded-md border border-amber-900/60 bg-amber-950/30 px-3 py-2 text-xs text-amber-100/80 font-mono break-all">
          {filePath}
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: 'Mode', value: mode },
          { label: 'Start', value: startLine },
          { label: 'End', value: endLine },
          { label: 'Lines', value: lineNumbersDisplay },
          { label: 'Chars', value: content ? content.length : undefined },
          { label: 'Window', value: windowId, mono: true },
        ]}
      />
      {content && (
        <pre className="px-3 py-2 rounded bg-slate-950 border border-amber-900/40 text-xs text-amber-50/80 font-mono overflow-x-auto max-h-[160px]">
          {content.length > 400 ? content.slice(0, 400) + '\n...' : content}
        </pre>
      )}
    </div>
  );
});
FileUpdateRequest.displayName = 'FileUpdateRequest';

// p1_file_delete
export const FileDeleteRequest = memo(({ args }: ToolRequestProps) => {
  const filePath = typeof args.file_path === 'string' ? args.file_path : undefined;
  const windowId = typeof args.windowId === 'string' ? args.windowId : undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-rose-900/60 bg-rose-950/20 p-3">
      <div className="flex flex-wrap items-center gap-2 text-rose-200">
        <Trash2 size={14} />
        <span className="font-medium text-sm">Delete File</span>
        {filePath && (
          <span className="text-[11px] font-mono text-rose-200/70">
            {formatPath(filePath)}
          </span>
        )}
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {filePath && (
        <div className="rounded-md border border-rose-900/60 bg-rose-950/30 px-3 py-2 text-xs text-rose-100/80 font-mono break-all">
          {filePath}
        </div>
      )}
      <KeyValueGrid rows={[{ label: 'Window', value: windowId, mono: true }]} />
    </div>
  );
});
FileDeleteRequest.displayName = 'FileDeleteRequest';

// p1_file_image_analyze
export const FileImageAnalyzeRequest = memo(({ args }: ToolRequestProps) => {
  const filePath = typeof args.file_path === 'string' ? args.file_path : undefined;
  const query = typeof args.query === 'string' ? args.query : undefined;
  const provider = typeof args.provider === 'string' ? args.provider : undefined;
  const model = typeof args.model === 'string' ? args.model : undefined;
  const windowId = typeof args.windowId === 'string' ? args.windowId : undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-purple-900/60 bg-purple-950/20 p-3">
      <div className="flex flex-wrap items-center gap-2 text-purple-200">
        <ImageIcon size={14} />
        <span className="font-medium text-sm">Analyze Image</span>
        {filePath && (
          <span className="text-[11px] font-mono text-purple-200/70">
            {formatPath(filePath)}
          </span>
        )}
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {filePath && (
        <div className="rounded-md border border-purple-900/60 bg-purple-950/30 px-3 py-2 text-xs text-purple-100/80 font-mono break-all">
          {filePath}
        </div>
      )}
      {query && <div className="text-xs text-slate-300">Query: {query}</div>}
      <KeyValueGrid
        rows={[
          { label: 'Provider', value: provider },
          { label: 'Model', value: model },
          { label: 'Window', value: windowId, mono: true },
        ]}
      />
    </div>
  );
});
FileImageAnalyzeRequest.displayName = 'FileImageAnalyzeRequest';

// p1_file_annotate
export const FileAnnotateRequest = memo(({ args }: ToolRequestProps) => {
  const assetPath = typeof args.assetPath === 'string' ? args.assetPath : undefined;
  const label = typeof args.label === 'string' ? args.label : undefined;
  const boundingBox =
    args.boundingBox && typeof args.boundingBox === 'object'
      ? (args.boundingBox as Record<string, unknown>)
      : undefined;
  const imageAnnotations = Array.isArray(args.imageAnnotations) ? args.imageAnnotations : undefined;
  const textSpans = Array.isArray(args.textSpans) ? args.textSpans : undefined;
  const windowId = typeof args.windowId === 'string' ? args.windowId : undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-blue-900/60 bg-blue-950/20 p-3">
      <div className="flex flex-wrap items-center gap-2 text-blue-200">
        <Pencil size={14} />
        <span className="font-medium text-sm">Annotate Asset</span>
        {assetPath && (
          <span className="text-[11px] font-mono text-blue-200/70">
            {formatPath(assetPath)}
          </span>
        )}
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {assetPath && (
        <div className="rounded-md border border-blue-900/60 bg-blue-950/30 px-3 py-2 text-xs text-blue-100/80 font-mono break-all">
          {assetPath}
        </div>
      )}
      {label && <div className="text-xs text-slate-300">Label: {label}</div>}
      <KeyValueGrid
        rows={[
          { label: 'Box', value: boundingBox ? 'Defined' : undefined },
          {
            label: 'Regions',
            value: imageAnnotations ? imageAnnotations.length : undefined,
          },
          { label: 'Spans', value: textSpans ? textSpans.length : undefined },
          { label: 'Window', value: windowId, mono: true },
        ]}
      />
    </div>
  );
});
FileAnnotateRequest.displayName = 'FileAnnotateRequest';

// p1_file_search
export const FileSearchRequest = memo(({ args }: ToolRequestProps) => {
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
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-3 rounded-lg border border-slate-800/70 bg-slate-900/60 p-3">
      <div className="flex flex-wrap items-center gap-2 text-slate-200">
        <File size={14} className="text-slate-400" />
        <span className="font-medium text-sm">Search Files</span>
        {path && <span className="text-[11px] font-mono text-slate-400">{path}</span>}
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {pattern && (
        <div className="rounded-md border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs text-slate-300 font-mono break-all">
          {pattern}
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: 'Path', value: path, mono: true },
          { label: 'File', value: filePattern, mono: true },
          { label: 'Glob', value: glob, mono: true },
          { label: 'Type', value: type },
          { label: 'Case', value: caseSensitive },
          { label: 'Max', value: maxResults },
          { label: 'Context', value: contextLines },
          { label: 'Hidden', value: hidden },
          { label: 'Window', value: windowId, mono: true },
        ]}
      />
    </div>
  );
});
FileSearchRequest.displayName = 'FileSearchRequest';
