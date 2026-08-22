import { memo } from 'react';

import type { ToolPresentationModel } from '../../../stores/toolPresentationStore';

type ToolTitleProps = {
  presentation: Partial<
    Pick<ToolPresentationModel, 'displayName' | 'operationLabel' | 'actionTitle' | 'label' | 'reason'>
  >;
  maxLength?: number;
  className?: string;
  isPending?: boolean;
};

const normalizeCaptionPart = (value: string | null | undefined): string =>
  typeof value === 'string' ? value.trim() : '';

const isSameCaptionPart = (left: string, right: string): boolean =>
  left.length > 0 && left.toLowerCase() === right.toLowerCase();

export const formatToolPresentationCaption = ({
  displayName,
  operationLabel,
  actionTitle,
  label,
  reason,
}: ToolTitleProps['presentation']): string => {
  const name = normalizeCaptionPart(displayName) || normalizeCaptionPart(label) || 'Tool';
  const action = normalizeCaptionPart(operationLabel) || normalizeCaptionPart(actionTitle);
  const distinctAction = action && !isSameCaptionPart(action, name) ? action : '';
  const distinctReason = normalizeCaptionPart(reason);
  const head = distinctAction ? `${name} (${distinctAction})` : name;
  if (!distinctReason || isSameCaptionPart(distinctReason, name) || isSameCaptionPart(distinctReason, distinctAction)) {
    return head;
  }
  return `${head} ${distinctReason}`;
};

const PROGRESSIVE_VERBS: Record<string, string> = {
  add: 'Adding',
  capture: 'Capturing',
  check: 'Checking',
  close: 'Closing',
  create: 'Creating',
  delete: 'Deleting',
  download: 'Downloading',
  execute: 'Running',
  get: 'Getting',
  install: 'Installing',
  launch: 'Launching',
  list: 'Listing',
  mark: 'Marking',
  open: 'Opening',
  read: 'Reading',
  run: 'Running',
  search: 'Searching',
  send: 'Sending',
  update: 'Updating',
  view: 'Viewing',
  wait: 'Waiting',
  write: 'Writing',
};

export const formatPendingToolTitle = (value: string): string => {
  const normalized = value.trim();
  if (!normalized) {
    return 'Working…';
  }
  if (/^search (content|paths)$/i.test(normalized)) {
    return 'Searching files…';
  }
  const [verb, ...rest] = normalized.split(/\s+/);
  const progressiveVerb = PROGRESSIVE_VERBS[verb.toLowerCase()];
  const progressive = progressiveVerb
    ? [progressiveVerb, rest.join(' ').toLowerCase()].filter(Boolean).join(' ')
    : normalized;
  return `${progressive.replace(/[.…]+$/u, '')}…`;
};

const truncate = (value: string, maxLength: number): string => {
  if (value.length <= maxLength) {
    return value;
  }
  return `${value.slice(0, Math.max(maxLength - 3, 0))}...`;
};

export const ToolTitle = memo(function ToolTitle({
  presentation,
  maxLength = 32,
  className = 'font-medium',
  isPending = false,
}: ToolTitleProps) {
  const canonicalOperation = /^(Add Todos|View Todos|Mark Todo Done)$/i.test(
    presentation.operationLabel ?? ''
  );
  const pendingPresentation =
    isPending && !canonicalOperation
      ? {
          ...presentation,
          actionTitle: presentation.actionTitle
            ? formatPendingToolTitle(presentation.actionTitle)
            : presentation.actionTitle,
          operationLabel: presentation.operationLabel
            ? formatPendingToolTitle(presentation.operationLabel)
            : presentation.operationLabel,
          label: presentation.actionTitle || presentation.operationLabel
            ? presentation.label
            : formatPendingToolTitle(presentation.label || presentation.displayName || 'Tool'),
        }
      : presentation;
  const rawLabel = formatToolPresentationCaption(pendingPresentation);
  const label = maxLength > 0 ? truncate(rawLabel, maxLength) : rawLabel;
  return <span className={className}>{label}</span>;
});
