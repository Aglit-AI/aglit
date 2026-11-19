import type { ReactNode } from 'react';

import type { LucideIcon } from 'lucide-react';

import { ToolPreviewDestination } from './ToolPreviewDestination';
import { ExpandableText } from '../../shared/ExpandableText';

/** Shared compact shell for assignment and cross-chat message activity. */
export function TaskActivityCard({
  icon: Icon,
  navigation,
  children,
}: {
  icon: LucideIcon;
  navigation: unknown;
  children: ReactNode;
}) {
  return (
    <div
      className="flex w-full min-w-0 items-start gap-1.5 rounded border border-border/70 bg-muted/25 px-2 py-1.5 text-[10px] leading-[14px] text-foreground transition-colors hover:bg-muted/50"
    >
      <Icon size={12} className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden />
      <ExpandableText text={children} title="Activity">
        {navigation ? <ToolPreviewDestination navigation={navigation} className="mt-4 text-sm font-medium underline">Open original chat</ToolPreviewDestination> : null}
      </ExpandableText>
    </div>
  );
}
