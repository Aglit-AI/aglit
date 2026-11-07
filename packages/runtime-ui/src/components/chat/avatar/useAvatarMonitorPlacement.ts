import { useLayoutEffect, type RefObject } from 'react';

/** Move only the existing viewer's bounds; its video, peer and input stay mounted. */
export function useAvatarMonitorPlacement(hostRef: RefObject<HTMLElement | null>, target: HTMLElement | null) {
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host || !target) return;
    const saved = new Map<string, { value: string; priority: string }>();
    const written = new Map<string, string>();
    const set = (name: string, value: string) => {
      if (!saved.has(name)) saved.set(name, { value: host.style.getPropertyValue(name), priority: host.style.getPropertyPriority(name) });
      written.set(name, value);
      host.style.setProperty(name, value, 'important');
    };
    const sync = () => {
      if (!target.isConnected || !host.isConnected) return;
      // The viewer and drawer share the same positioned page frame. Inline priority
      // overrides the compact/mobile rules which normally park its viewer behind chat.
      set('position', 'absolute');
      const parent = host.offsetParent as HTMLElement | null;
      if (!parent) return;
      const frame = parent.getBoundingClientRect(), rect = target.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const sx = frame.width && parent.clientWidth ? frame.width / parent.clientWidth : 1;
      const sy = frame.height && parent.clientHeight ? frame.height / parent.clientHeight : 1;
      const values: Record<string, string> = {
        left: `${(rect.left - frame.left) / sx + parent.scrollLeft}px`,
        top: `${(rect.top - frame.top) / sy + parent.scrollTop}px`,
        width: `${rect.width / sx}px`, height: `${rect.height / sy}px`,
        right: 'auto', bottom: 'auto', 'min-width': '0', 'min-height': '0',
        'max-width': 'none', 'max-height': 'none', margin: '0', transform: 'none',
        display: 'block', visibility: 'visible', opacity: '1', 'z-index': '40',
        'pointer-events': 'none', overflow: 'hidden',
      };
      for (const [name, value] of Object.entries(values)) set(name, value);
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(target);
    if (host.parentElement) observer.observe(host.parentElement);
    window.addEventListener('resize', sync);
    window.addEventListener('scroll', sync, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', sync);
      window.removeEventListener('scroll', sync, true);
      // Restore only our own layout writes, preserving any newer owner update.
      for (const [name, original] of saved) if (host.style.getPropertyValue(name) === written.get(name)) {
        if (original.value) host.style.setProperty(name, original.value, original.priority);
        else host.style.removeProperty(name);
      }
    };
  }, [hostRef, target]);
}
