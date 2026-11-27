import { type ReactNode, memo } from 'react';

import { Dialog } from '../../Dialog';

type ChatSurfaceDialogProps = {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  headerExtra?: ReactNode;
  children: ReactNode;
  fitContent?: boolean;
};

export const ChatSurfaceDialog = memo(function ChatSurfaceDialog({
  isOpen,
  onClose,
  title,
  headerExtra,
  children,
  fitContent = false,
}: ChatSurfaceDialogProps) {
  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={title}
      showHeaderIcon={false}
      maxWidth="5xl"
      contentScrollable={false}
      contentClassName="flex min-h-0 flex-1 flex-col p-0"
      className={fitContent ? 'min-h-0' : 'data-[dialog-layout=modal]:min-h-[min(70vh,640px)]'}
      headerExtra={headerExtra}
    >
      {children}
    </Dialog>
  );
});
