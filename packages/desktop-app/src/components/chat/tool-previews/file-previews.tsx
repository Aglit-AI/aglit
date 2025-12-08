import { memo } from 'react';

import { Eye, FileEdit, FilePlus, FileText, Trash2 } from 'lucide-react';

import { CodePreview } from '../live-stream/CodePreview';
import { SplitDiffPreview } from '../live-stream/SplitDiffPreview';
import { shortenPath } from './helpers';

interface FileWritePreviewProps {
  filePath: string;
  content: string;
  language: string | null;
}

// Create file: show the proposed file content
export const FileWritePreview = memo(({ filePath, content, language }: FileWritePreviewProps) => {
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-emerald-300">
        <FilePlus size={16} />
        <span className="font-medium">Creating file</span>
      </div>
      <div className="rounded-lg border border-slate-700/60 overflow-hidden">
        <div className="flex items-center gap-2 px-3 py-2 bg-slate-900/80 border-b border-slate-700/60">
          <FileText size={14} className="text-slate-400" />
          <span className="text-xs font-mono text-slate-300" title={filePath}>
            {shortenPath(filePath)}
          </span>
        </div>
        {content ? (
          <CodePreview
            value={content}
            language={language}
            showLineNumbers
            textSize="xs"
            className="max-h-[400px]"
          />
        ) : (
          <div className="px-4 py-3 text-sm text-slate-400 italic">
            Content will be shown after execution
          </div>
        )}
      </div>
    </div>
  );
});
FileWritePreview.displayName = 'FileWritePreview';

interface FileUpdatePreviewProps {
  filePath: string;
  diff?: string;
  content?: string; // Content to write (shown before execution when diff not available)
  language: string | null;
}

// Edit file: show diff after execution, or content before execution
export const FileUpdatePreview = memo(({ filePath, diff, content, language }: FileUpdatePreviewProps) => {
  // After execution: show the diff
  if (diff) {
    return (
      <div className="space-y-3">
        <div className="flex items-center gap-2 text-amber-300">
          <FileEdit size={16} />
          <span className="font-medium">Editing file</span>
        </div>
        <div className="rounded-lg border border-slate-700/60 overflow-hidden">
          <div className="flex items-center gap-2 px-3 py-2 bg-slate-900/80 border-b border-slate-700/60">
            <FileText size={14} className="text-slate-400" />
            <span className="text-xs font-mono text-slate-300" title={filePath}>
              {shortenPath(filePath)}
            </span>
          </div>
          <SplitDiffPreview diffText={diff} className="rounded-none border-0" />
        </div>
      </div>
    );
  }

  // Before execution: show the content that will be written
  if (content) {
    return (
      <div className="space-y-3">
        <div className="flex items-center gap-2 text-amber-300">
          <FileEdit size={16} />
          <span className="font-medium">Editing file</span>
        </div>
        <div className="rounded-lg border border-slate-700/60 overflow-hidden">
          <div className="flex items-center gap-2 px-3 py-2 bg-slate-900/80 border-b border-slate-700/60">
            <FileText size={14} className="text-slate-400" />
            <span className="text-xs font-mono text-slate-300" title={filePath}>
              {shortenPath(filePath)}
            </span>
          </div>
          <CodePreview
            value={content}
            language={language}
            showLineNumbers
            textSize="xs"
            className="max-h-[400px]"
          />
        </div>
      </div>
    );
  }

  return null;
});
FileUpdatePreview.displayName = 'FileUpdatePreview';

interface FileDeletePreviewProps {
  filePath: string;
}

export const FileDeletePreview = memo(({ filePath }: FileDeletePreviewProps) => (
  <div className="space-y-3">
    <div className="flex items-center gap-2 text-rose-300">
      <Trash2 size={16} />
      <span className="font-medium">Deleting file</span>
    </div>
    <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3">
      <div className="flex items-center gap-2">
        <FileText size={14} className="text-rose-400" />
        <span className="text-sm font-mono text-rose-200" title={filePath}>
          {filePath}
        </span>
      </div>
    </div>
  </div>
));
FileDeletePreview.displayName = 'FileDeletePreview';

interface FileViewPreviewProps {
  filePath: string;
  content?: string;
  language: string | null;
}

export const FileViewPreview = memo(({ filePath, content, language }: FileViewPreviewProps) => (
  <div className="space-y-3">
    <div className="flex items-center gap-2 text-sky-300">
      <Eye size={16} />
      <span className="font-medium">Reading file</span>
    </div>
    <div className="rounded-lg border border-slate-700/60 overflow-hidden">
      <div className="flex items-center gap-2 px-3 py-2 bg-slate-900/80 border-b border-slate-700/60">
        <FileText size={14} className="text-slate-400" />
        <span className="text-xs font-mono text-slate-300" title={filePath}>
          {shortenPath(filePath)}
        </span>
      </div>
      {content ? (
        <CodePreview
          value={content}
          language={language}
          showLineNumbers
          textSize="xs"
          className="max-h-[400px]"
        />
      ) : (
        <div className="px-4 py-3 text-sm text-slate-400 italic">
          Content will be shown after execution
        </div>
      )}
    </div>
  </div>
));
FileViewPreview.displayName = 'FileViewPreview';
