/* eslint-disable no-control-regex -- intentionally strips unsafe control characters from rendered diffs */
import { useTypedTranslation } from '@/i18n';

import { MessageSquarePlus } from 'lucide-react';
import { Fragment, memo, useMemo, type ReactNode } from 'react';

interface SplitDiffPreviewProps {
  diffText: string;
  className?: string;
  wrap?: boolean;
  lineNumbers?: boolean;
  onSelectAddedLine?: (line: number) => void;
  addedLineDetail?: { line: number; content: ReactNode };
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
  oldLine?: number;
  newLine?: number;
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

  let oldLine = 0;
  let newLine = 0;
  let oldCount = 0;
  let newCount = 0;
  return contentLines.map((line, index) => {
    const type: DiffVisualType = line.startsWith('@@')
      ? 'separator'
      : line.startsWith('-')
        ? 'removed'
        : line.startsWith('+')
          ? 'added'
          : 'context';

    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u.exec(line);
    if (hunk) {
      oldLine = Number(hunk[1]);
      oldCount = Number(hunk[2] ?? 1);
      newLine = Number(hunk[3]);
      newCount = Number(hunk[4] ?? 1);
    }
    const oldAnchor = oldCount > 0 && (line.startsWith('-') || line.startsWith(' ')) ? oldLine++ : undefined;
    const newAnchor = newCount > 0 && (line.startsWith('+') || line.startsWith(' ')) ? newLine++ : undefined;
    if (oldAnchor !== undefined) oldCount--;
    if (newAnchor !== undefined) newCount--;
    return {
      key: `line-${index}`,
      text: type === 'removed' || type === 'added' || line.startsWith(' ') ? line.slice(1) : line,
      type,
      oldLine: oldAnchor,
      newLine: newAnchor,
    };
  });
};

const typeClasses: Record<DiffVisualType, string> = {
  context: 'bg-[var(--aglit-color-code)] text-[var(--aglit-color-on-code)] border-[var(--aglit-color-border)]',
  removed: 'bg-[var(--aglit-danger-soft)] text-[var(--aglit-color-on-code)] border-[var(--aglit-color-border)]',
  added: 'bg-[var(--aglit-color-success-surface)] text-[var(--aglit-color-on-code)] border-[var(--aglit-color-border)]',
  separator: 'bg-[var(--aglit-color-raised)] text-[var(--aglit-color-secondary)] border-[var(--aglit-color-border)] font-semibold',
};

const DiffCell = ({
  text,
  type,
  marker,
  wrap,
  numbers,
  onSelectAddedLine,
}: {
  text: string;
  type: DiffVisualType;
  marker?: string;
  wrap: boolean;
  numbers?: Pick<DiffRow, 'oldLine' | 'newLine'>;
  onSelectAddedLine?: (line: number) => void;
}) => {
  const content = normalizeLine(text);
  const headLine = numbers?.newLine;
  return (
    <div
      className={`grid ${numbers ? 'grid-cols-[2.5rem_2.5rem_1rem_minmax(0,1fr)]' : 'grid-cols-[1rem_minmax(0,1fr)]'} ${wrap ? 'whitespace-pre-wrap [overflow-wrap:anywhere]' : 'whitespace-pre'} border px-1.5 py-0 font-mono text-[10px] leading-[14px] ${typeClasses[type]}`}
    >
      {numbers && <>
        <span aria-label={numbers.oldLine === undefined ? undefined : `Base line ${numbers.oldLine}`} className="select-none text-right opacity-60">{numbers.oldLine}</span>
        {type === 'added' && headLine !== undefined && onSelectAddedLine ? (
          <button type="button" aria-label={`Comment on added line ${headLine}`} title={`Comment on added line ${headLine}`} onClick={() => onSelectAddedLine(headLine)}
            className="flex min-h-8 items-center justify-center gap-0.5 rounded-sm hover:bg-[var(--aglit-color-raised)] focus-visible:outline">
            <MessageSquarePlus size={13} className="shrink-0" aria-hidden="true" />{headLine}
          </button>
        ) : (
          <span aria-label={headLine === undefined ? undefined : `Head line ${headLine}`} className="select-none text-right opacity-60">{headLine}</span>
        )}
      </>}
      <span className="select-none text-center font-semibold opacity-55" aria-hidden="true">
        {marker ?? ''}
      </span>
      <span>{content || '\u00A0'}</span>
    </div>
  );
};

function SplitDiffPreviewComponent({ diffText, className, wrap = false, lineNumbers = false, onSelectAddedLine, addedLineDetail }: SplitDiffPreviewProps) {
  const { t } = useTypedTranslation();
  const rows = useMemo(() => parseDiffRows(diffText), [diffText]);

  if (rows.length === 0) {
    return (
      <div className={`rounded border border-[var(--aglit-color-border)] bg-[var(--aglit-color-code)] px-2 py-1.5 ${className ?? ''}`}>
        <p className="text-[10px] leading-[14px] text-[var(--aglit-color-secondary)]">{t('liveStream.splitDiff.noChanges')}</p>
      </div>
    );
  }

  return (
    <div
      className={`${wrap ? 'min-w-0' : 'h-36 min-h-0 min-w-0 max-w-full overflow-auto'} rounded-xl border border-[var(--aglit-color-border)] bg-[var(--aglit-color-code)] ${className ?? ''}`}
    >
      <div className={`flex flex-col gap-px ${wrap ? 'min-w-0' : 'w-max min-w-full'}`}>
        {rows.map(row => (
          <Fragment key={row.key}>
            <DiffCell
              text={row.text}
              type={row.type}
              wrap={wrap}
              numbers={lineNumbers ? row : undefined}
              onSelectAddedLine={onSelectAddedLine}
              marker={row.type === 'removed' ? '−' : row.type === 'added' ? '+' : ''}
            />
            {row.type === 'added' && addedLineDetail && row.newLine === addedLineDetail.line && addedLineDetail.content}
          </Fragment>
        ))}
      </div>
    </div>
  );
}

export const SplitDiffPreview = memo(SplitDiffPreviewComponent);
SplitDiffPreview.displayName = 'SplitDiffPreview';
