/**
 * File tool response components
 */
import { memo } from 'react';

import { Eye, File, FileEdit, ImageIcon, Pencil, Trash2, XCircle } from 'lucide-react';

import { ToolResponseProps, extractTypedOutput } from '../../shared';

function formatPath(path: string | undefined): string {
  if (!path) return '';
  const parts = path.split('/');
  if (parts.length > 4) {
    return '.../' + parts.slice(-3).join('/');
  }
  return path;
}

// p1_file_view
export const FileViewResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const filePath = args.file_path as string | undefined;
  const result = extractTypedOutput<{ content?: string; lineCount?: number }>(_meta?.result, _meta);
  const content = result?.content;
  const lineCount = result?.lineCount;
  return (
    <div className="space-y-3">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Eye size={16} />}
        <span className="font-medium">File View {filePath ? formatPath(filePath) : ''}</span>
      </div>
      {lineCount && <div className="text-xs text-slate-500">{lineCount} lines</div>}
      {content && (
        <pre className="px-3 py-2 rounded bg-slate-900 border border-slate-700/60 text-xs text-slate-300 font-mono overflow-x-auto max-h-[200px]">
          {content.length > 1000 ? content.slice(0, 1000) + '\n...' : content}
        </pre>
      )}
    </div>
  );
});
FileViewResponse.displayName = 'FileViewResponse';

// p1_file_write
export const FileWriteResponse = memo(({ args, isError }: ToolResponseProps) => {
  const filePath = args.file_path as string | undefined;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <File size={16} />}
        <span className="font-medium">{isError ? 'Write Failed' : 'File Written'}</span>
      </div>
      {filePath && (
        <div className="text-xs text-slate-400 font-mono break-all">{formatPath(filePath)}</div>
      )}
    </div>
  );
});
FileWriteResponse.displayName = 'FileWriteResponse';

// p1_file_update
export const FileUpdateResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const filePath = args.file_path as string | undefined;
  const result = extractTypedOutput<{ diff?: string }>(_meta?.result, _meta);
  const diff = result?.diff;
  return (
    <div className="space-y-3">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-amber-300'}`}>
        {isError ? <XCircle size={16} /> : <FileEdit size={16} />}
        <span className="font-medium">{isError ? 'Update Failed' : 'File Updated'}</span>
      </div>
      {filePath && (
        <div className="text-xs text-slate-400 font-mono break-all">{formatPath(filePath)}</div>
      )}
      {diff && (
        <pre className="px-3 py-2 rounded bg-slate-900 border border-slate-700/60 text-xs text-slate-300 font-mono overflow-x-auto max-h-[200px]">
          {diff.length > 1000 ? diff.slice(0, 1000) + '\n...' : diff}
        </pre>
      )}
    </div>
  );
});
FileUpdateResponse.displayName = 'FileUpdateResponse';

// p1_file_delete
export const FileDeleteResponse = memo(({ args, isError }: ToolResponseProps) => {
  const filePath = args.file_path as string | undefined;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Trash2 size={16} />}
        <span className="font-medium">{isError ? 'Delete Failed' : 'File Deleted'}</span>
      </div>
      {filePath && (
        <div className="text-xs text-slate-400 font-mono break-all">{formatPath(filePath)}</div>
      )}
    </div>
  );
});
FileDeleteResponse.displayName = 'FileDeleteResponse';

// p1_file_image_analyze
export const FileImageAnalyzeResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const filePath = args.file_path as string | undefined;
  const result = extractTypedOutput<{ analysis?: string }>(_meta?.result, _meta);
  const analysis = result?.analysis;
  return (
    <div className="space-y-3">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-purple-300'}`}>
        {isError ? <XCircle size={16} /> : <ImageIcon size={16} />}
        <span className="font-medium">{isError ? 'Analysis Failed' : 'Image Analyzed'}</span>
      </div>
      {filePath && (
        <div className="text-xs text-slate-400 font-mono break-all">{formatPath(filePath)}</div>
      )}
      {analysis && <div className="text-sm text-slate-300">{analysis}</div>}
    </div>
  );
});
FileImageAnalyzeResponse.displayName = 'FileImageAnalyzeResponse';

// p1_file_annotate
export const FileAnnotateResponse = memo(({ args, isError }: ToolResponseProps) => {
  const assetPath = args.assetPath as string | undefined;
  const label = args.label as string | undefined;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-blue-300'}`}>
        {isError ? <XCircle size={16} /> : <Pencil size={16} />}
        <span className="font-medium">{isError ? 'Annotation Failed' : 'Asset Annotated'}</span>
      </div>
      {assetPath && (
        <div className="text-xs text-slate-400 font-mono break-all">{formatPath(assetPath)}</div>
      )}
      {label && <div className="text-xs text-slate-500">Label: {label}</div>}
    </div>
  );
});
FileAnnotateResponse.displayName = 'FileAnnotateResponse';
