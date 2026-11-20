import { type ReactNode, memo } from 'react';

import { Dialog, useDialogLayout } from '../../Dialog';

function SurfaceHeader({ title, extra }: { title: string; extra?: ReactNode }) {
  const { isMobilePage } = useDialogLayout();
  if (isMobilePage) return null;
  return (
    <div className="flex flex-shrink-0 items-center gap-3 border-b border-neutral-200 bg-white py-4 pl-4 pr-14 sm:py-5 sm:pl-6">
      <h2 className="min-w-0 flex-1 truncate text-base font-semibold leading-tight text-neutral-950 sm:text-lg">
        {title}
      </h2>
      {extra ? <div className="min-w-0 flex-none">{extra}</div> : null}
    </div>
  );
}

type ChatSurfaceDialogProps = {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  headerExtra?: ReactNode;
  children: ReactNode;
  fitContent?: boolean;
  fullScreen?: boolean;
};

export const ChatSurfaceDialog = memo(function ChatSurfaceDialog({
  isOpen,
  onClose,
  title,
  headerExtra,
  children,
  fitContent = false,
  fullScreen = false,
}: ChatSurfaceDialogProps) {
  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={title}
      showHeaderIcon={false}
      maxWidth="5xl"
      fullScreen={fullScreen}
      fullScreenOnCompact
      contentScrollable={false}
      contentClassName="flex min-h-0 flex-1 flex-col p-0"
      className={fitContent ? 'min-h-0' : 'min-h-[min(70vh,640px)]'}
      headerContent={<SurfaceHeader title={title} extra={headerExtra} />}
      mobileHeaderExtra={headerExtra}
    >
      {children}
    </Dialog>
  );
});
