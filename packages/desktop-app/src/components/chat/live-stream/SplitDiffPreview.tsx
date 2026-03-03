import { useTypedTranslation } from '@/i18n';

import { memo, useMemo } from 'react';

interface SplitDiffPreviewProps {
  diffText: string;
  className?: string;
}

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
  return value.replace(/\t/g, '  ');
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

  diffText.split('\n').forEach((line, index) => {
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
  context: 'bg-slate-950/50 text-slate-100 border-slate-800/60',
  removed: 'bg-rose-500/20 text-rose-100 border-rose-500/40',
  added: 'bg-emerald-500/20 text-emerald-100 border-emerald-500/40',
  empty: 'bg-slate-950/30 text-slate-600 border-transparent',
  separator: 'bg-slate-900/80 text-slate-400 border-slate-800/80 font-semibold uppercase',
};

const DiffCell = ({ text, type }: { text: string | null; type: DiffVisualType }) => {
  const content = normalizeLine(text ?? '');
  return (
    <div
      className={`whitespace-pre-wrap break-words overflow-wrap-anywhere border px-3 py-1 font-mono text-xs leading-relaxed ${typeClasses[type]}`}
      style={{ wordBreak: 'break-word', overflowWrap: 'anywhere' }}
    >
      {content || '\u00A0'}
    </div>
  );
};

function SplitDiffPreviewComponent({ diffText, className }: SplitDiffPreviewProps) {
  const { t } = useTypedTranslation();
  const rows = useMemo(() => parseDiffRows(diffText), [diffText]);

  if (rows.length === 0) {
    return (
      <div
        className={`rounded-2xl border border-slate-800/70 bg-slate-950/60 p-4 ${className ?? ''}`}
      >
        <p className="text-sm text-slate-400">{t('liveStream.splitDiff.noChanges')}</p>
      </div>
    );
  }

  return (
    <div
      className={`min-h-0 overflow-auto rounded-2xl border border-slate-800/70 bg-slate-900/40 ${className ?? ''}`}
    >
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
              <DiffCell text={row.leftText} type={row.leftType} />
              <DiffCell text={row.rightText} type={row.rightType} />
            </div>
          );
        })}
      </div>
    </div>
  );
}

export const SplitDiffPreview = memo(SplitDiffPreviewComponent);
SplitDiffPreview.displayName = 'SplitDiffPreview';
