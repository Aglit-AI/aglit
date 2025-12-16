/**
 * File tool request components
 */
import { memo } from 'react';

import { Eye, File, FileEdit, ImageIcon, Pencil, Trash2 } from 'lucide-react';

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
  const filePath = args.file_path as string | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <Eye size={14} className="text-blue-400" />
        <span className="font-medium text-sm">View File</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {filePath && (
        <div className="text-xs text-slate-400 font-mono break-all">{formatPath(filePath)}</div>
      )}
    </div>
  );
});
FileViewRequest.displayName = 'FileViewRequest';

// p1_file_write
export const FileWriteRequest = memo(({ args }: ToolRequestProps) => {
  const filePath = args.file_path as string | undefined;
  const content = args.content as string | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-emerald-300">
        <File size={14} />
        <span className="font-medium text-sm">Write File</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {filePath && (
        <div className="text-xs text-slate-400 font-mono break-all">{formatPath(filePath)}</div>
      )}
      {content && (
        <pre className="px-3 py-2 rounded bg-slate-900 border border-slate-700/60 text-xs text-slate-300 font-mono overflow-x-auto max-h-[150px]">
          {content.length > 500 ? content.slice(0, 500) + '\n...' : content}
        </pre>
      )}
    </div>
  );
});
FileWriteRequest.displayName = 'FileWriteRequest';

// p1_file_update
export const FileUpdateRequest = memo(({ args }: ToolRequestProps) => {
  const filePath = args.file_path as string | undefined;
  const content = args.content as string | undefined;
  const mode = args.mode as string | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-amber-300">
        <FileEdit size={14} />
        <span className="font-medium text-sm">Update File {mode ? `(${mode})` : ''}</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {filePath && (
        <div className="text-xs text-slate-400 font-mono break-all">{formatPath(filePath)}</div>
      )}
      {content && (
        <pre className="px-3 py-2 rounded bg-slate-900 border border-slate-700/60 text-xs text-slate-300 font-mono overflow-x-auto max-h-[150px]">
          {content.length > 500 ? content.slice(0, 500) + '\n...' : content}
        </pre>
      )}
    </div>
  );
});
FileUpdateRequest.displayName = 'FileUpdateRequest';

// p1_file_delete
export const FileDeleteRequest = memo(({ args }: ToolRequestProps) => {
  const filePath = args.file_path as string | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-rose-300">
        <Trash2 size={14} />
        <span className="font-medium text-sm">Delete File</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {filePath && (
        <div className="text-xs text-rose-400/80 font-mono break-all">{formatPath(filePath)}</div>
      )}
    </div>
  );
});
FileDeleteRequest.displayName = 'FileDeleteRequest';

// p1_file_image_analyze
export const FileImageAnalyzeRequest = memo(({ args }: ToolRequestProps) => {
  const filePath = args.file_path as string | undefined;
  const query = args.query as string | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-purple-300">
        <ImageIcon size={14} />
        <span className="font-medium text-sm">Analyze Image</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {filePath && (
        <div className="text-xs text-slate-400 font-mono break-all">{formatPath(filePath)}</div>
      )}
      {query && <div className="text-xs text-slate-500 mt-1">Query: {query}</div>}
    </div>
  );
});
FileImageAnalyzeRequest.displayName = 'FileImageAnalyzeRequest';

// p1_file_annotate
export const FileAnnotateRequest = memo(({ args }: ToolRequestProps) => {
  const assetPath = args.assetPath as string | undefined;
  const label = args.label as string | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-blue-300">
        <Pencil size={14} />
        <span className="font-medium text-sm">Annotate Asset</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {assetPath && (
        <div className="text-xs text-slate-400 font-mono break-all">{formatPath(assetPath)}</div>
      )}
      {label && <div className="text-xs text-slate-500">Label: {label}</div>}
    </div>
  );
});
FileAnnotateRequest.displayName = 'FileAnnotateRequest';
