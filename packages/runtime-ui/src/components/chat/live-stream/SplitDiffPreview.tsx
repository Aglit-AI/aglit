/* eslint-disable no-control-regex -- intentionally strips unsafe control characters from rendered diffs */
import { useTypedTranslation } from '@/i18n';

import { memo, useMemo } from 'react';

interface SplitDiffPreviewProps {
  diffText: string;
  className?: string;
  wrap?: boolean;
}

export type DiffStats = {
  added: number;
  removed: number;
};

export const summarizeDiff = (diff: string | null | undefined): DiffStats | null => {
  if (!diff) return null;
  const rows = parseDiffRows(diff);
  const added = rows.filter(row => row.type === 'added').length;
  const removed = rows.filter(row => row.type === 'removed').length;
  return added || removed ? { added, removed } : null;
};

const PATCH_BOUNDARY_LINE = /^\*{3}\s+(?:Begin|End)\s+Patch\s*$/iu;
const PATCH_FILE_HEADER_LINE = /^\*{3}\s+(?:Update|Add|Delete)\s+File:\s*(?<path>.+?)\s*$/iu;
const PATCH_MOVE_HEADER_LINE = /^\*{3}\s+Move to:\s*.+?\s*$/iu;
// Control characters are intentionally removed before rendering untrusted diff text.
const INVISIBLE_OR_CONTROL_CHARACTERS = new RegExp(
  '[\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u206f\\ufeff]',
  'gu'
);

export const sanitizeDiffDisplayText = (value: string): string =>
  value.replace(INVISIBLE_OR_CONTROL_CHARACTERS, '').replace(/[\u00a0\u202f]/gu, ' ');

export const extractPatchFilePath = (diffText: string | undefined): string | undefined => {
  if (!diffText) return undefined;
  for (const rawLine of diffText.split(/\r?\n/u)) {
    const line = sanitizeDiffDisplayText(rawLine);
    const match = PATCH_FILE_HEADER_LINE.exec(line);
    const path = match?.groups?.path?.trim();
    if (path) return path;
  }
  return undefined;
};

export const sanitizePatchDiffText = (diffText: string): string =>
  sanitizeDiffDisplayText(diffText)
    .split(/\r?\n/u)
    .filter(line => {
      const trimmed = line.trim();
      return (
        !PATCH_BOUNDARY_LINE.test(trimmed) &&
        !PATCH_FILE_HEADER_LINE.test(trimmed) &&
        !PATCH_MOVE_HEADER_LINE.test(trimmed)
      );
    })
    .join('\n')
    .trimEnd();

type DiffVisualType = 'context' | 'removed' | 'added' | 'separator';

type DiffRow = {
  key: string;
  text: string;
  type: DiffVisualType;
};

const normalizeLine = (value: string): string =>
  sanitizeDiffDisplayText(value).replace(/\t/g, '  ');

const parseDiffRows = (diffText: string): DiffRow[] => {
  const sanitized = sanitizePatchDiffText(diffText);
  if (!sanitized) return [];

  let remainingOld = 0;
  let remainingNew = 0;
  const lines = sanitized.split('\n');
  const contentLines = lines.filter((line, index) => {
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u.exec(line);
    if (hunk) {
      remainingOld = Number(hunk[2] ?? 1);
      remainingNew = Number(hunk[4] ?? 1);
      return true;
    }
    // Inside a hunk, even ---/+++ can be actual file contents.
    if (remainingOld > 0 || remainingNew > 0) {
      if (line.startsWith('-') || line.startsWith(' ')) remainingOld -= 1;
      if (line.startsWith('+') || line.startsWith(' ')) remainingNew -= 1;
      return true;
    }
    const isFileHeader =
      (line.startsWith('--- ') && lines[index + 1]?.startsWith('+++ ')) ||
      (line.startsWith('+++ ') && lines[index - 1]?.startsWith('--- '));
    return !isFileHeader && !/^(?:diff --git |index |Index: |={3,}$)/u.test(line);
  });

  return contentLines.map((line, index) => {
    const type: DiffVisualType = line.startsWith('@@')
      ? 'separator'
      : line.startsWith('-')
        ? 'removed'
        : line.startsWith('+')
          ? 'added'
          : 'context';

    return {
      key: `line-${index}`,
      text: type === 'removed' || type === 'added' || line.startsWith(' ') ? line.slice(1) : line,
      type,
    };
  });
};

const typeClasses: Record<DiffVisualType, string> = {
  context: 'bg-card/70 text-foreground border-border/60',
  removed: 'bg-rose-100/95 text-slate-950 border-rose-300/80',
  added: 'bg-emerald-100/95 text-slate-950 border-emerald-300/80',
  separator: 'bg-muted/70 text-foreground/70 border-border/70 font-semibold',
};

const DiffCell = ({
  text,
  type,
  marker,
  wrap,
}: {
  text: string;
  type: DiffVisualType;
  marker?: string;
  wrap: boolean;
}) => {
  const content = normalizeLine(text);
  return (
    <div
      className={`grid grid-cols-[1rem_minmax(0,1fr)] ${wrap ? 'whitespace-pre-wrap [overflow-wrap:anywhere]' : 'whitespace-pre'} border px-1.5 py-0 font-mono text-[10px] leading-[14px] ${typeClasses[type]}`}
    >
      <span className="select-none text-center font-semibold opacity-55" aria-hidden="true">
        {marker ?? ''}
      </span>
      <span>{content || '\u00A0'}</span>
    </div>
  );
};

function SplitDiffPreviewComponent({ diffText, className, wrap = false }: SplitDiffPreviewProps) {
  const { t } = useTypedTranslation();
  const rows = useMemo(() => parseDiffRows(diffText), [diffText]);

  if (rows.length === 0) {
    return (
      <div className={`rounded border border-border/70 bg-card/60 px-2 py-1.5 ${className ?? ''}`}>
        <p className="text-[10px] leading-[14px] text-muted-foreground">{t('liveStream.splitDiff.noChanges')}</p>
      </div>
    );
  }

  return (
    <div
      className={`${wrap ? 'min-w-0' : 'h-36 min-h-0 min-w-0 max-w-full overflow-auto'} rounded-xl border border-border/70 bg-card/40 ${className ?? ''}`}
    >
      <div className={`flex flex-col gap-px ${wrap ? 'min-w-0' : 'w-max min-w-full'}`}>
        {rows.map(row => (
          <DiffCell
            key={row.key}
            text={row.text}
            type={row.type}
            wrap={wrap}
            marker={row.type === 'removed' ? '−' : row.type === 'added' ? '+' : ''}
          />
        ))}
      </div>
    </div>
  );
}

export const SplitDiffPreview = memo(SplitDiffPreviewComponent);
SplitDiffPreview.displayName = 'SplitDiffPreview';
