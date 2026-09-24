import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { Eye, FileEdit, FilePlus, FileText, Trash2 } from 'lucide-react';

import { FileTextPreview } from '../../../../api/src/services/agent/FileTextPreview';
import { isTextProofPath } from '../../../../api/src/services/agent/file-text-preview-policy';
import { CodePreview } from '../live-stream/CodePreview';
import {
  SplitDiffPreview,
  extractPatchFilePath,
  sanitizeDiffDisplayText,
} from '../live-stream/SplitDiffPreview';
import { ToolPreviewHeader } from '../tools/components/ToolPreviewHeader';
import { Model3DPreview } from '../tools/response/file/Model3DPreview';
import { shortenPath } from './helpers';

interface FileWritePreviewProps {
  filePath: string;
  content: string;
  language: string | null;
}

type DiffStats = {
  added: number;
  removed: number;
};

const summarizeDiff = (diff: string | null | undefined): DiffStats | null => {
  if (!diff) {
    return null;
  }
  let added = 0;
  let removed = 0;
  diff.split('\n').forEach(line => {
    if (line.startsWith('+++') || line.startsWith('---')) {
      return;
    }
    if (line.startsWith('+')) {
      added += 1;
    } else if (line.startsWith('-')) {
      removed += 1;
    }
  });
  return added > 0 || removed > 0 ? { added, removed } : null;
};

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
    <span className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-full border border-border/70 bg-muted/55 px-1.5 py-0.5 font-mono text-[10px] leading-none">
      <span className="text-emerald-700 dark:text-emerald-300">+{stats.added}</span>
      <span className="text-rose-700 dark:text-rose-300">-{stats.removed}</span>
    </span>
  );
});

const compactDisplayPath = (filePath: string | undefined): string => {
  const sanitized = sanitizeDiffDisplayText(filePath ?? '').trim();
  return sanitized ? shortenPath(sanitized) : '';
};

const FilePathLabel = memo(function FilePathLabel({ filePath }: { filePath?: string }) {
  const label = compactDisplayPath(filePath);
  if (!label) return null;
  const suffixMatch = label.match(/^(.*?)(\.[^./\\]+)$/u);
  const pathStem = suffixMatch?.[1] ?? label;
  const suffix = suffixMatch?.[2] ?? '';
  return (
    <span
      className="flex min-w-0 items-center rounded-md border border-border/60 bg-muted/40 px-1.5 py-0.5 font-mono text-[10px] text-foreground/75"
      title={sanitizeDiffDisplayText(filePath ?? '')}
    >
      <span className="min-w-0 truncate">{pathStem}</span>
      {suffix ? <span className="shrink-0 font-semibold text-foreground">{suffix}</span> : null}
    </span>
  );
});

// Create file: show the proposed file content
export const FileWritePreview = memo(({ filePath, content }: FileWritePreviewProps) => {
  const { t } = useTypedTranslation();
  const diff = content ? buildNewFileDiff(filePath, content) : '';
  const diffStats = summarizeDiff(diff);
  return (
    <div className="space-y-1 text-foreground">
      <div className="flex min-w-0 items-center gap-1.5">
        <ToolPreviewHeader icon={<FilePlus size={12} />} title={t('toolPreviews.file.create')} />
        <FilePathLabel filePath={filePath} />
        <DiffStatsBadge stats={diffStats} />
      </div>
      {content && <SplitDiffPreview diffText={diff} className="rounded border border-border/60" />}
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
}

// Edit file: show diff after execution, or content before execution
export const FileUpdatePreview = memo(
  ({ filePath, diff, content, language, action }: FileUpdatePreviewProps) => {
    const { t } = useTypedTranslation();
    const isPatch = typeof action === 'string' && action.trim().toLowerCase() === 'patch';
    const effectiveDiff = diff ?? (isPatch ? content : undefined);
    const effectiveFilePath =
      filePath && filePath !== 'Patch'
        ? filePath
        : (extractPatchFilePath(effectiveDiff) ?? undefined);
    const diffStats = summarizeDiff(effectiveDiff);
    const leadingIcon = isPatch ? <FileText size={12} /> : <FileEdit size={12} />;
    if (effectiveDiff) {
      return (
        <div className="space-y-1 text-foreground">
          <div className="flex min-w-0 items-center gap-1.5">
            <ToolPreviewHeader icon={leadingIcon} title={t('toolPreviews.file.edit')} />
            <FilePathLabel filePath={effectiveFilePath} />
            <DiffStatsBadge stats={diffStats} />
          </div>
          <SplitDiffPreview diffText={effectiveDiff} className="rounded border border-border/60" />
        </div>
      );
    }

    if (content) {
      return (
        <div className="space-y-1 text-foreground">
          <div className="flex min-w-0 items-center gap-1.5">
            <ToolPreviewHeader icon={leadingIcon} title={t('toolPreviews.file.edit')} />
            <FilePathLabel filePath={effectiveFilePath} />
          </div>
          <CodePreview
            value={content}
            language={language}
            textSize="xs"
            className="h-36 rounded border border-border/60"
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
  <FileDeletePreviewContent filePath={filePath} />
));
FileDeletePreview.displayName = 'FileDeletePreview';

const FileDeletePreviewContent = ({ filePath }: FileDeletePreviewProps) => {
  const { t } = useTypedTranslation();
  return (
    <div className="flex min-w-0 items-center gap-1.5 text-foreground">
      <ToolPreviewHeader icon={<Trash2 size={12} />} title={t('toolPreviews.file.delete')} />
      <FilePathLabel filePath={filePath} />
    </div>
  );
};

interface FileViewPreviewProps {
  filePath: string;
  content?: string;
  language: string | null;
  mimeType?: string;
}

export const FileViewPreview = memo(
  ({ filePath, content, language, mimeType }: FileViewPreviewProps) => {
    const { t } = useTypedTranslation();
    const normalizedPath = filePath.toLowerCase();
    const normalizedMime = (mimeType || '').toLowerCase();
    if (isTextProofPath(normalizedPath) || normalizedMime === 'text/plain') {
      return content ? (
        <FileTextPreview
          filePath={filePath}
          content={content}
          readLabel={t('toolPreviews.file.read')}
        />
      ) : null;
    }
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
      <div className="space-y-1 text-foreground">
        <div className="flex min-w-0 items-center gap-1.5">
          <ToolPreviewHeader icon={<Eye size={12} />} title={t('toolPreviews.file.read')} />
          <FilePathLabel filePath={filePath} />
        </div>
        {show3dPreview ? (
          <Model3DPreview filePath={filePath} mimeType={mimeType} />
        ) : (
          content && (
            <CodePreview
              value={content}
              language={language}
              textSize="xs"
              className="h-36 border-0 bg-transparent shadow-none"
            />
          )
        )}
      </div>
    );
  }
);
FileViewPreview.displayName = 'FileViewPreview';
