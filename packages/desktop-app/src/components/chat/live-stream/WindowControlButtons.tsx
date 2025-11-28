import { type MouseEvent, memo } from 'react';

export interface WindowControlButtonsProps {
  onClose?: () => void;
  onMinimize?: () => void;
  onExpand?: () => void;
}

/**
 * macOS-style window control buttons (traffic lights).
 * Red = close, Yellow = minimize, Green = expand
 */
export const WindowControlButtons = memo(function WindowControlButtons({
  onClose,
  onMinimize,
  onExpand,
}: WindowControlButtonsProps) {
  const handleClose = (e: MouseEvent) => {
    e.stopPropagation();
    onClose?.();
  };

  const handleMinimize = (e: MouseEvent) => {
    e.stopPropagation();
    onMinimize?.();
  };

  const handleExpand = (e: MouseEvent) => {
    e.stopPropagation();
    onExpand?.();
  };

  return (
    <>
      <button
        type="button"
        aria-label="Close stream"
        onClick={handleClose}
        className="h-2.5 w-2.5 rounded-full bg-[#ff5f56] transition-transform hover:scale-110 active:scale-95"
        title="Close"
      />
      <button
        type="button"
        aria-label="Minimize stream"
        onClick={handleMinimize}
        className="h-2.5 w-2.5 rounded-full bg-[#ffbd2e] transition-transform hover:scale-110 active:scale-95"
        title="Minimize"
      />
      <button
        type="button"
        aria-label="Expand stream"
        onClick={handleExpand}
        className="h-2.5 w-2.5 rounded-full bg-[#27c93f] transition-transform hover:scale-110 active:scale-95"
        title="Expand"
      />
    </>
  );
});
