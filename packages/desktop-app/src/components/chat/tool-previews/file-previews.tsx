import { memo } from 'react';

import { Eye, FileEdit, FilePlus, Trash2 } from 'lucide-react';

import { CodePreview } from '../live-stream/CodePreview';
import { SplitDiffPreview } from '../live-stream/SplitDiffPreview';
import { Model3DPreview } from '../tools/response/file/Model3DPreview';
import { shortenPath } from './helpers';

interface FileWritePreviewProps {
  filePath: string;
  content: string;
  language: string | null;
}

// Create file: show the proposed file content
export const FileWritePreview = memo(({ filePath, content, language }: FileWritePreviewProps) => {
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5 text-emerald-300">
        <FilePlus size={12} />
        <span className="font-medium text-[11px]">Create</span>
        <span className="text-[10px] font-mono text-slate-400 truncate" title={filePath}>
          {shortenPath(filePath)}
        </span>
      </div>
      {content && (
        <CodePreview
          value={content}
          language={language}
          textSize="xs"
          className="max-h-[200px] rounded border border-slate-700/60"
        />
      )}
    </div>
  );
});
FileWritePreview.displayName = 'FileWritePreview';

interface FileUpdatePreviewProps {
  filePath: string;
  diff?: string;
  content?: string;
  language: string | null;
}

// Edit file: show diff after execution, or content before execution
export const FileUpdatePreview = memo(
  ({ filePath, diff, content, language }: FileUpdatePreviewProps) => {
    if (diff) {
      return (
        <div className="space-y-1">
          <div className="flex items-center gap-1.5 text-amber-300">
            <FileEdit size={12} />
            <span className="font-medium text-[11px]">Edit</span>
            <span className="text-[10px] font-mono text-slate-400 truncate" title={filePath}>
              {shortenPath(filePath)}
            </span>
          </div>
          <SplitDiffPreview diffText={diff} className="rounded border border-slate-700/60" />
        </div>
      );
    }

    if (content) {
      return (
        <div className="space-y-1">
          <div className="flex items-center gap-1.5 text-amber-300">
            <FileEdit size={12} />
            <span className="font-medium text-[11px]">Edit</span>
            <span className="text-[10px] font-mono text-slate-400 truncate" title={filePath}>
              {shortenPath(filePath)}
            </span>
          </div>
          <CodePreview
            value={content}
            language={language}
            textSize="xs"
            className="max-h-[200px] rounded border border-slate-700/60"
          />
        </div>
      );
    }

    return null;
  }
);
FileUpdatePreview.displayName = 'FileUpdatePreview';

interface FileDeletePreviewProps {
  filePath: string;
}

export const FileDeletePreview = memo(({ filePath }: FileDeletePreviewProps) => (
  <div className="flex items-center gap-1.5 text-rose-300">
    <Trash2 size={12} />
    <span className="font-medium text-[11px]">Delete</span>
    <span className="text-[10px] font-mono text-rose-200 truncate" title={filePath}>
      {filePath}
    </span>
  </div>
));
FileDeletePreview.displayName = 'FileDeletePreview';

interface FileViewPreviewProps {
  filePath: string;
  content?: string;
  language: string | null;
  mimeType?: string;
}

export const FileViewPreview = memo(
  ({ filePath, content, language, mimeType }: FileViewPreviewProps) => {
    const normalizedPath = filePath.toLowerCase();
    const normalizedMime = (mimeType || '').toLowerCase();
    const show3dPreview =
      normalizedPath.endsWith('.glb') ||
      normalizedPath.endsWith('.gltf') ||
      normalizedPath.endsWith('.stl') ||
      normalizedPath.endsWith('.fbx') ||
      normalizedMime.includes('gltf') ||
      normalizedMime.includes('stl') ||
      normalizedMime.includes('fbx') ||
      normalizedMime.includes('obj') ||
      normalizedMime.includes('usdz');

    return (
      <div className="space-y-1">
        <div className="flex items-center gap-1.5 text-sky-300">
          <Eye size={12} />
          <span className="font-medium text-[11px]">Read</span>
          <span className="text-[10px] font-mono text-slate-400 truncate" title={filePath}>
            {shortenPath(filePath)}
          </span>
        </div>
        {show3dPreview ? (
          <Model3DPreview filePath={filePath} mimeType={mimeType} />
        ) : (
          content && (
            <CodePreview
              value={content}
              language={language}
              textSize="xs"
              className="max-h-[200px] rounded border border-slate-700/60"
            />
          )
        )}
      </div>
    );
  }
);
FileViewPreview.displayName = 'FileViewPreview';
