import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { FileEdit, FilePlus, FileText, Trash2 } from 'lucide-react';

import { CodePreview } from '../live-stream/CodePreview';
import {
  SplitDiffPreview,
  summarizeDiff,
  type DiffStats,
  extractPatchFilePath,
} from '../live-stream/SplitDiffPreview';
import { ToolPreviewHeader } from '../tools/components/ToolPreviewHeader';
import { FilePathLabel } from '../shared/FilePathLabel';

interface FileWritePreviewProps {
  filePath: string;
  content: string;
  language: string | null;
}

const buildNewFileDiff = (filePath: string, content: string): string => {
  const lines = content.split('\n');
  return [`--- /dev/null`, `+++ ${filePath}`, `@@ -0,0 +1,${Math.max(lines.length, 1)} @@`]
    .concat(lines.map(line => `+${line}`))
    .join('\n');
};

const DiffStatsBadge = memo(function DiffStatsBadge({ stats }: { stats: DiffStats | null }) {
  if (!stats) {
    return null;
  }
  return (
    <span className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-full border tool-preview-border tool-preview-raised px-1.5 py-0.5 font-mono text-[10px] leading-none">
      <span className="tool-preview-text-success tool-preview-text-success">+{stats.added}</span>
      <span className="tool-preview-text-danger tool-preview-text-danger">-{stats.removed}</span>
    </span>
  );
});

// Create file: show the proposed file content
export const FileWritePreview = memo(({ filePath, content }: FileWritePreviewProps) => {
  const { t } = useTypedTranslation();
  const diff = content ? buildNewFileDiff(filePath, content) : '';
  const diffStats = summarizeDiff(diff);
  return (
    <div className="space-y-1 tool-preview-text">
      <div className="flex min-w-0 items-center gap-1.5">
        <ToolPreviewHeader icon={<FilePlus size={12} />} title={t('toolPreviews.file.create')} />
        <FilePathLabel filePath={filePath} />
        <DiffStatsBadge stats={diffStats} />
      </div>
      {content && <SplitDiffPreview diffText={diff} className="rounded border tool-preview-border" />}
    </div>
  );
});
FileWritePreview.displayName = 'FileWritePreview';

interface FileUpdatePreviewProps {
  filePath: string;
  diff?: string;
  content?: string;
  language: string | null;
  action?: string;
  oldString?: string;
  newString?: string;
  showResponse?: boolean;
  isError?: boolean;
}

// Edit file: show diff after execution, or content before execution
export const FileUpdatePreview = memo(
  ({ filePath, diff, content, language, action, oldString, newString, showResponse, isError }: FileUpdatePreviewProps) => {
    const { t } = useTypedTranslation();
    const isPatch = typeof action === 'string' && action.trim().toLowerCase() === 'patch';
    // Replacement arguments are an audited edit excerpt, not the complete prior file.
    const replacementDiff = typeof oldString === 'string' && typeof newString === 'string'
      ? ['@@ Edit excerpt @@',
          ...oldString.split('\n').map(line => `-${line}`),
          ...newString.split('\n').map(line => `+${line}`)].join('\n')
      : undefined;
    const effectiveDiff = diff ?? (isPatch ? content : undefined) ?? replacementDiff;
    const effectiveFilePath =
      filePath && filePath !== 'Patch'
        ? filePath
        : (extractPatchFilePath(effectiveDiff) ?? undefined);
    const diffStats = summarizeDiff(effectiveDiff);
    const leadingIcon = isPatch ? <FileText size={12} /> : <FileEdit size={12} />;
    if (effectiveDiff) {
      return (
        <div className="space-y-1 tool-preview-text">
          <div className="flex min-w-0 items-center gap-1.5">
            <ToolPreviewHeader icon={leadingIcon} title={t('toolPreviews.file.edit')} />
            <FilePathLabel filePath={effectiveFilePath} />
            <DiffStatsBadge stats={diffStats} />
          </div>
          <SplitDiffPreview diffText={effectiveDiff} className="rounded border tool-preview-border" />
        </div>
      );
    }

    if (content) {
      return (
        <div className="space-y-1 tool-preview-text">
          <div className="flex min-w-0 items-center gap-1.5">
            <ToolPreviewHeader icon={leadingIcon} title={t('toolPreviews.file.edit')} />
            <FilePathLabel filePath={effectiveFilePath} />
          </div>
          <CodePreview
            value={content}
            language={language}
            textSize="xxs"
            compact
            className="h-36 rounded border tool-preview-border"
          />
        </div>
      );
    }

    return (
      <div className="min-w-0 space-y-1 text-[10px] tool-preview-text">
        <FilePathLabel filePath={effectiveFilePath} />
        <p className="break-words tool-preview-secondary">
          {showResponse
            ? (isError ? 'File edit failed.' : 'No saved edit content is available.')
            : 'Edit details are loading.'}
        </p>
      </div>
    );
  }
);
FileUpdatePreview.displayName = 'FileUpdatePreview';

interface FileDeletePreviewProps {
  filePath: string;
}

export const FileDeletePreview = memo(({ filePath }: FileDeletePreviewProps) => (
  <FileDeletePreviewContent filePath={filePath} />
));
FileDeletePreview.displayName = 'FileDeletePreview';

const FileDeletePreviewContent = ({ filePath }: FileDeletePreviewProps) => {
  const { t } = useTypedTranslation();
  return (
    <div className="flex min-w-0 items-center gap-1.5 tool-preview-text">
      <ToolPreviewHeader icon={<Trash2 size={12} />} title={t('toolPreviews.file.delete')} />
      <FilePathLabel filePath={filePath} />
    </div>
  );
};
