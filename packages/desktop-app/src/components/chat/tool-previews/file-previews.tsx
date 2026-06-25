import { useTypedTranslation } from '@/i18n';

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
    <span className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-full border border-slate-700/70 bg-slate-900/70 px-1.5 py-0.5 font-mono text-[10px] leading-none">
      <span className="text-emerald-300">+{stats.added}</span>
      <span className="text-rose-300">-{stats.removed}</span>
    </span>
  );
});

// Create file: show the proposed file content
export const FileWritePreview = memo(({ filePath, content }: FileWritePreviewProps) => {
  const { t } = useTypedTranslation();
  const diff = content ? buildNewFileDiff(filePath, content) : '';
  const diffStats = summarizeDiff(diff);
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5 text-emerald-300">
        <FilePlus size={12} />
        <span className="font-medium text-[11px]">{t('toolPreviews.file.create')}</span>
        <span className="text-[10px] font-mono text-slate-400 truncate" title={filePath}>
          {shortenPath(filePath)}
        </span>
        <DiffStatsBadge stats={diffStats} />
      </div>
      {content && (
        <SplitDiffPreview diffText={diff} className="rounded border border-slate-700/60" />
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
  action?: string;
}

// Edit file: show diff after execution, or content before execution
export const FileUpdatePreview = memo(
  ({ filePath, diff, content, language, action }: FileUpdatePreviewProps) => {
    const { t } = useTypedTranslation();
    const isPatch = typeof action === 'string' && action.trim().toLowerCase() === 'patch';
    const diffStats = summarizeDiff(diff);
    const leadingIcon = isPatch ? (
      <img
        src="/icons/textedit-app-macos.png"
        alt=""
        className="h-3 w-3 rounded-[2px] object-contain"
      />
    ) : (
      <FileEdit size={12} />
    );
    if (diff) {
      return (
        <div className="space-y-1">
          <div className="flex items-center gap-1.5 text-amber-300">
            {leadingIcon}
            <span className="font-medium text-[11px]">{t('toolPreviews.file.edit')}</span>
            <span className="text-[10px] font-mono text-slate-400 truncate" title={filePath}>
              {shortenPath(filePath)}
            </span>
            <DiffStatsBadge stats={diffStats} />
          </div>
          <SplitDiffPreview diffText={diff} className="rounded border border-slate-700/60" />
        </div>
      );
    }

    if (content) {
      return (
        <div className="space-y-1">
          <div className="flex items-center gap-1.5 text-amber-300">
            {leadingIcon}
            <span className="font-medium text-[11px]">{t('toolPreviews.file.edit')}</span>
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
  <FileDeletePreviewContent filePath={filePath} />
));
FileDeletePreview.displayName = 'FileDeletePreview';

const FileDeletePreviewContent = ({ filePath }: FileDeletePreviewProps) => {
  const { t } = useTypedTranslation();
  return (
    <div className="flex items-center gap-1.5 text-rose-300">
      <Trash2 size={12} />
      <span className="font-medium text-[11px]">{t('toolPreviews.file.delete')}</span>
      <span className="text-[10px] font-mono text-rose-200 truncate" title={filePath}>
        {filePath}
      </span>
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
          <span className="font-medium text-[11px]">{t('toolPreviews.file.read')}</span>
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
