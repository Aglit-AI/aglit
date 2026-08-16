/* eslint-disable no-control-regex -- intentionally strips unsafe control characters from rendered diffs */
import { useTypedTranslation } from '@/i18n';

import { memo, useMemo } from 'react';

interface SplitDiffPreviewProps {
  diffText: string;
  className?: string;
}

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

type DiffVisualType = 'context' | 'removed' | 'added' | 'empty' | 'separator';

type DiffRow = {
  key: string;
  leftText: string | null;
  rightText: string | null;
  leftType: DiffVisualType;
  rightType: DiffVisualType;
};

const normalizeLine = (value: string | undefined | null): string => {
  if (!value) {
    return '';
  }
  return sanitizeDiffDisplayText(value).replace(/\t/g, '  ');
};

const parseDiffRows = (diffText: string): DiffRow[] => {
  if (!diffText) {
    return [];
  }

  const rows: DiffRow[] = [];
  let pendingRemovalRow: DiffRow | null = null;

  const pushRow = (row: DiffRow) => {
    rows.push(row);
    if (row.leftType === 'removed' && row.rightType === 'empty') {
      pendingRemovalRow = row;
    } else {
      pendingRemovalRow = null;
    }
  };

  sanitizePatchDiffText(diffText)
    .split('\n')
    .forEach((line, index) => {
      const trimmed = line.replace(/\r$/u, '');

      if (trimmed.startsWith('@@')) {
        pendingRemovalRow = null;
        pushRow({
          key: `sep-${index}`,
          leftText: trimmed,
          rightText: trimmed,
          leftType: 'separator',
          rightType: 'separator',
        });
        return;
      }

      if (trimmed.startsWith('-')) {
        const row: DiffRow = {
          key: `rm-${index}`,
          leftText: trimmed.slice(1),
          rightText: null,
          leftType: 'removed',
          rightType: 'empty',
        };
        pushRow(row);
        return;
      }

      if (trimmed.startsWith('+')) {
        const additionText = trimmed.slice(1);
        if (
          pendingRemovalRow &&
          pendingRemovalRow.rightType === 'empty' &&
          !pendingRemovalRow.rightText
        ) {
          pendingRemovalRow.rightText = additionText;
          pendingRemovalRow.rightType = 'added';
          pendingRemovalRow = null;
        } else {
          pushRow({
            key: `add-${index}`,
            leftText: null,
            rightText: additionText,
            leftType: 'empty',
            rightType: 'added',
          });
        }
        return;
      }

      pendingRemovalRow = null;
      pushRow({
        key: `ctx-${index}`,
        leftText: trimmed.startsWith(' ') ? trimmed.slice(1) : trimmed,
        rightText: trimmed.startsWith(' ') ? trimmed.slice(1) : trimmed,
        leftType: 'context',
        rightType: 'context',
      });
    });

  return rows;
};

const typeClasses: Record<DiffVisualType, string> = {
  context: 'bg-card/70 text-foreground border-border/60',
  removed: 'bg-rose-100/95 text-slate-950 border-rose-300/80',
  added: 'bg-emerald-100/95 text-slate-950 border-emerald-300/80',
  empty: 'bg-muted/35 text-muted-foreground border-transparent',
  separator: 'bg-muted/70 text-foreground/70 border-border/70 font-semibold',
};

const DiffCell = ({
  text,
  type,
  marker,
}: {
  text: string | null;
  type: DiffVisualType;
  marker?: string;
}) => {
  const content = normalizeLine(text ?? '');
  return (
    <div
      className={`grid grid-cols-[1.25rem_minmax(0,1fr)] whitespace-pre-wrap break-words overflow-wrap-anywhere border px-2 py-1 font-mono text-[10px] leading-4 ${typeClasses[type]}`}
      style={{ wordBreak: 'break-word', overflowWrap: 'anywhere' }}
    >
      <span className="select-none text-center font-semibold opacity-55" aria-hidden="true">
        {marker ?? ''}
      </span>
      <span>{content || '\u00A0'}</span>
    </div>
  );
};

function SplitDiffPreviewComponent({ diffText, className }: SplitDiffPreviewProps) {
  const { t } = useTypedTranslation();
  const rows = useMemo(() => parseDiffRows(diffText), [diffText]);

  if (rows.length === 0) {
    return (
      <div className={`rounded-2xl border border-border/70 bg-card/60 p-4 ${className ?? ''}`}>
        <p className="text-sm text-muted-foreground">{t('liveStream.splitDiff.noChanges')}</p>
      </div>
    );
  }

  return (
    <div
      className={`h-36 min-h-0 overflow-auto rounded-xl border border-border/70 bg-card/40 ${className ?? ''}`}
    >
      <div className="sticky top-0 z-10 grid grid-cols-2 border-b border-border/70 bg-background/95 text-[9px] font-semibold uppercase tracking-wide text-muted-foreground backdrop-blur">
        <div className="px-3 py-1.5">Before</div>
        <div className="border-l border-border/70 px-3 py-1.5">After</div>
      </div>
      <div className="grid grid-cols-2 gap-px">
        {rows.map(row => {
          if (row.leftType === 'separator' && row.rightType === 'separator') {
            return (
              <div key={row.key} className="col-span-2">
                <DiffCell text={row.leftText} type="separator" />
              </div>
            );
          }
          return (
            <div key={row.key} className="contents">
              <DiffCell
                text={row.leftText}
                type={row.leftType}
                marker={row.leftType === 'removed' ? '−' : ''}
              />
              <DiffCell
                text={row.rightText}
                type={row.rightType}
                marker={row.rightType === 'added' ? '+' : ''}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}

export const SplitDiffPreview = memo(SplitDiffPreviewComponent);
SplitDiffPreview.displayName = 'SplitDiffPreview';
