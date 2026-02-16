import { memo, useCallback, useEffect, useRef, useState } from 'react';

import MarkdownRenderer from '../../MarkdownRenderer';

type VoiceChatDialogPanelProps = {
  agentName: string;
  text: string;
  italic: boolean;
  resetKey?: string | null;
  onOpenReasoning?: () => void;
};

export const VoiceChatDialogPanel = memo(function VoiceChatDialogPanel({
  agentName,
  text,
  italic,
  resetKey,
  onOpenReasoning,
}: VoiceChatDialogPanelProps) {
  const dialogScrollRef = useRef<HTMLDivElement>(null);
  const [dialogHasOverflow, setDialogHasOverflow] = useState(false);
  const [dialogCanScrollUp, setDialogCanScrollUp] = useState(false);
  const [dialogCanScrollDown, setDialogCanScrollDown] = useState(false);
  const dialogIsInteractive = Boolean(onOpenReasoning);
  const DEFAULT_DIALOG_HEIGHT = 68;
  const MIN_DIALOG_HEIGHT = 56;
  const DEFAULT_MAX_DIALOG_HEIGHT = 420;
  const [viewportMaxHeight, setViewportMaxHeight] = useState(DEFAULT_MAX_DIALOG_HEIGHT);
  const [dialogHeight, setDialogHeight] = useState(DEFAULT_DIALOG_HEIGHT);
  const resizeStartRef = useRef<{ y: number; height: number } | null>(null);
  const suppressClickRef = useRef(false);
  const resolvedMaxHeight = Math.max(
    MIN_DIALOG_HEIGHT,
    Math.min(DEFAULT_MAX_DIALOG_HEIGHT, viewportMaxHeight)
  );

  useEffect(() => {
    setDialogHeight(prev => Math.min(prev, resolvedMaxHeight));
  }, [resolvedMaxHeight]);

  useEffect(() => {
    setDialogHeight(Math.min(DEFAULT_DIALOG_HEIGHT, resolvedMaxHeight));
  }, [DEFAULT_DIALOG_HEIGHT, resolvedMaxHeight, resetKey]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const reserved = 240;
    const updateMaxHeight = () => {
      const next = Math.max(
        MIN_DIALOG_HEIGHT,
        Math.min(DEFAULT_MAX_DIALOG_HEIGHT, window.innerHeight - reserved)
      );
      setViewportMaxHeight(next);
    };
    updateMaxHeight();
    window.addEventListener('resize', updateMaxHeight);
    return () => window.removeEventListener('resize', updateMaxHeight);
  }, []);

  useEffect(() => {
    const node = dialogScrollRef.current;
    if (node) {
      node.scrollTop = 0;
    }
    const checkOverflow = () => {
      const current = dialogScrollRef.current;
      if (!current) return;
      const hasOverflow = current.scrollHeight - current.clientHeight > 1;
      setDialogHasOverflow(hasOverflow);
      setDialogCanScrollUp(current.scrollTop > 2);
      setDialogCanScrollDown(current.scrollTop + current.clientHeight < current.scrollHeight - 2);
    };
    checkOverflow();
    const timeout = setTimeout(checkOverflow, 50);
    return () => clearTimeout(timeout);
  }, [text, dialogHeight]);

  const handleDialogScroll = useCallback(() => {
    const node = dialogScrollRef.current;
    if (!node) return;
    setDialogCanScrollUp(node.scrollTop > 2);
    const hasOverflow = node.scrollHeight - node.clientHeight > 1;
    setDialogHasOverflow(hasOverflow);
    setDialogCanScrollDown(node.scrollTop + node.clientHeight < node.scrollHeight - 2);
  }, []);

  const handleResizePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.currentTarget.setPointerCapture) {
        event.currentTarget.setPointerCapture(event.pointerId);
      }
      suppressClickRef.current = true;
      resizeStartRef.current = { y: event.clientY, height: dialogHeight };
      const handlePointerMove = (moveEvent: PointerEvent) => {
        if (!resizeStartRef.current) return;
        const delta = resizeStartRef.current.y - moveEvent.clientY;
        const nextHeight = Math.min(
          resolvedMaxHeight,
          Math.max(MIN_DIALOG_HEIGHT, resizeStartRef.current.height + delta)
        );
        setDialogHeight(nextHeight);
      };
      const handlePointerUp = () => {
        resizeStartRef.current = null;
        window.removeEventListener('pointermove', handlePointerMove);
        window.removeEventListener('pointerup', handlePointerUp);
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 0);
      };
      window.addEventListener('pointermove', handlePointerMove);
      window.addEventListener('pointerup', handlePointerUp);
    },
    [dialogHeight, resolvedMaxHeight]
  );

  return (
    <div className="pointer-events-auto">
      {/* Outer frame border - clickable when pending approval */}
      <div
        className={`relative rounded-lg p-[2px] ${
          dialogIsInteractive ? 'cursor-pointer hover:opacity-90 transition-opacity' : ''
        }`}
        style={{
          background: 'linear-gradient(135deg, #3b82f6, #1e40af, #3b82f6)',
        }}
        onClick={
          dialogIsInteractive
            ? event => {
                if (suppressClickRef.current) {
                  event.preventDefault();
                  event.stopPropagation();
                  return;
                }
                onOpenReasoning?.();
              }
            : undefined
        }
        role={dialogIsInteractive ? 'button' : undefined}
        tabIndex={dialogIsInteractive ? 0 : undefined}
        onKeyDown={
          dialogIsInteractive
            ? e => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onOpenReasoning?.();
                }
              }
            : undefined
        }
      >
        {/* Inner dialog box */}
        <div className="bg-slate-900/95 backdrop-blur-sm rounded-md px-5 py-3 relative">
          <div
            className="absolute left-0 right-0 top-0 h-4 cursor-row-resize"
            onPointerDown={handleResizePointerDown}
            onClick={event => {
              event.preventDefault();
              event.stopPropagation();
            }}
            title="Drag to resize"
          />
          {/* Speaker name tag */}
          <div className="absolute -top-3 left-4">
            <div
              className="px-3 py-1 rounded text-xs font-semibold text-white"
              style={{
                background: 'linear-gradient(135deg, #3b82f6, #1e40af)',
                boxShadow: '0 2px 8px rgba(59, 130, 246, 0.4)',
              }}
            >
              {agentName}
            </div>
          </div>
          {/* Dialog text - assistant response only */}
          <div
            ref={dialogScrollRef}
            className="text-white/95 text-base leading-relaxed overflow-y-auto pr-1"
            style={{ height: dialogHeight, maxHeight: resolvedMaxHeight }}
            onScroll={handleDialogScroll}
          >
            <MarkdownRenderer
              content={text}
              className={`prose prose-invert prose-base max-w-none ${
                italic ? 'italic text-white/70' : 'text-white/95'
              }`}
              enableBreaks
            />
          </div>
          {dialogHasOverflow && dialogCanScrollUp ? (
            <div className="pointer-events-none absolute top-2 right-2">
              <div className="w-0 h-0 border-l-[5px] border-r-[5px] border-b-[7px] border-l-transparent border-r-transparent border-b-slate-200/90 drop-shadow-md animate-pulse" />
            </div>
          ) : null}
          {dialogHasOverflow && dialogCanScrollDown ? (
            <div className="pointer-events-none absolute bottom-2 right-2">
              <div className="w-0 h-0 border-l-[5px] border-r-[5px] border-t-[7px] border-l-transparent border-r-transparent border-t-slate-200/90 drop-shadow-md animate-pulse" />
            </div>
          ) : null}
          {/* Corner decorations */}
          <div className="absolute top-1 left-1 w-2 h-2 border-l-2 border-t-2 border-blue-500/50 rounded-tl" />
          <div className="absolute top-1 right-1 w-2 h-2 border-r-2 border-t-2 border-blue-500/50 rounded-tr" />
          <div className="absolute bottom-1 left-1 w-2 h-2 border-l-2 border-b-2 border-blue-500/50 rounded-bl" />
          <div className="absolute bottom-1 right-1 w-2 h-2 border-r-2 border-b-2 border-blue-500/50 rounded-br" />
        </div>
      </div>
    </div>
  );
});
