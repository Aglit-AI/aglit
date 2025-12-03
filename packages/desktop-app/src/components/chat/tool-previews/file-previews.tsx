import { memo, useMemo } from 'react';

import { Eye, FileEdit, FilePlus, FileText, Trash2 } from 'lucide-react';

import { CodePreview } from '../live-stream/CodePreview';
import { SplitDiffPreview } from '../live-stream/SplitDiffPreview';
import { shortenPath } from './helpers';

// Generate a unified diff string where all lines are additions
const generateAdditionsDiff = (filePath: string, content: string): string => {
  if (!content) return '';
  const lines = content.split('\n');
  const lineCount = lines.length;
  const header = `--- /dev/null\n+++ ${filePath}\n@@ -0,0 +1,${lineCount} @@\n`;
  const addedLines = lines.map(line => `+${line}`).join('\n');
  return header + addedLines;
};

interface FileWritePreviewProps {
  filePath: string;
  content: string;
  language: string | null;
}

export const FileWritePreview = memo(({ filePath, content }: FileWritePreviewProps) => {
  const diffText = useMemo(() => generateAdditionsDiff(filePath, content), [filePath, content]);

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
        <SplitDiffPreview diffText={diffText} className="rounded-none border-0 max-h-[400px]" />
      </div>
    </div>
  );
});
FileWritePreview.displayName = 'FileWritePreview';

interface FileUpdatePreviewProps {
  filePath: string;
  oldContent?: string;
  newContent?: string;
  diff?: string;
  language: string | null;
}

export const FileUpdatePreview = memo(
  ({ filePath, oldContent, newContent, diff, language }: FileUpdatePreviewProps) => {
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

    if (oldContent !== undefined && newContent !== undefined) {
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
            <div className="grid grid-cols-2 gap-px bg-slate-800">
              <div>
                <div className="px-2 py-1 bg-rose-500/20 text-rose-300 text-[10px] uppercase tracking-wide font-semibold">
                  Before
                </div>
                <CodePreview
                  value={oldContent}
                  language={language}
                  showLineNumbers
                  textSize="xs"
                  className="max-h-[300px]"
                />
              </div>
              <div>
                <div className="px-2 py-1 bg-emerald-500/20 text-emerald-300 text-[10px] uppercase tracking-wide font-semibold">
                  After
                </div>
                <CodePreview
                  value={newContent}
                  language={language}
                  showLineNumbers
                  textSize="xs"
                  className="max-h-[300px]"
                />
              </div>
            </div>
          </div>
        </div>
      );
    }

    if (newContent) {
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
              value={newContent}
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
  }
);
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
