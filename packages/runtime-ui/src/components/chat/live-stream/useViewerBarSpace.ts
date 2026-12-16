import { useLayoutEffect, useState, type RefObject } from 'react';

const neighbors = [
  'stream-chat-workspace-actions', 'webrtc-live-stream-expand-button',
  'webrtc-live-stream-more-actions', 'assigned-device-control',
].map(name => `[data-testid="${name}"]`).join(',');

// The chat can occupy most of a wide window. Measure the actual free strip
// inside the video pane, including controls rendered by its parent.
export function useViewerBarSpace(surface: RefObject<HTMLDivElement | null>, enabled: boolean) {
  const [space, setSpace] = useState<{ left: number; right: number; top: number; width: number }>();
  useLayoutEffect(() => {
    const el = surface.current;
    if (!enabled || !el) return;
    const stage = el.closest('.aglit-new-chat-stream-stage') ?? el.parentElement;
    if (!stage) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      if (!rect.width || !el.clientWidth) return;
      const scale = el.clientWidth / rect.width;
      const occupied: [number, number][] = [];
      let below = 8;
      for (const button of stage.querySelectorAll<HTMLElement>(neighbors)) {
        const box = button.getBoundingClientRect();
        if (!box.width || box.bottom <= rect.top || box.top >= rect.top + 48 / scale ||
            box.right <= rect.left || box.left >= rect.right) continue;
        occupied.push([Math.min(el.clientWidth - 8, Math.floor((box.left - rect.left) * scale) - 6),
          Math.ceil((box.right - rect.left) * scale) + 6]);
        below = Math.max(below, Math.ceil((box.bottom - rect.top) * scale) + 6);
      }
      // Chat actions and fullscreen may move to the same edge. Keep the
      // widest contiguous gap even as the splitter moves across the midpoint.
      let left = 8, end = 8, cursor = 8, top = 8;
      occupied.push([el.clientWidth - 8, el.clientWidth]);
      for (const [start, stop] of occupied.sort(([a], [b]) => a - b)) {
        if (start - cursor > end - left) {
          left = cursor;
          end = start;
        }
        cursor = Math.max(cursor, stop);
      }
      // A single viewer-menu button is the last inline size.
      if (end - left < 36) {
        top = below;
        left = 8;
        end = el.clientWidth - 8;
      }
      const right = el.clientWidth - end;
      const width = el.clientWidth - left - right;
      setSpace(old => old && old.width === width && old.left === left && old.right === right && old.top === top ? old : { left, right, top, width });
    };
    const resize = new ResizeObserver(update);
    const observe = () => {
      resize.disconnect();
      resize.observe(el);
      stage.querySelectorAll(neighbors).forEach(node => resize.observe(node));
      update();
    };
    observe();
    const children = new MutationObserver(records => {
      if (records.some(record => [...record.addedNodes, ...record.removedNodes].some(node =>
        node instanceof Element && (node.matches(neighbors) || node.querySelector(neighbors))))) observe();
    });
    children.observe(stage, { childList: true, subtree: true });
    return () => { resize.disconnect(); children.disconnect(); };
  }, [surface, enabled]);
  return enabled ? space : undefined;
}
