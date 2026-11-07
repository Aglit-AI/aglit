import { useLayoutEffect, useRef, useState, type ReactNode, type CSSProperties, type RefObject } from 'react';
import { SecureImage } from '../../shared/SecureMedia';
import { avatarAssetSource } from './avatarAssets';
import type { StorybookSettings, AvatarSceneRect } from './avatarPresentation';

const position = (rect: AvatarSceneRect): CSSProperties => ({ left: `${rect.x}%`, top: `${rect.y}%`, width: `${rect.width}%`, height: `${rect.height}%` });

/** One fitted image coordinate system keeps the real video inside its painted bezel. */
export function AvatarRoom({ background, avatar, desktop, onOpenComputer }: {
  background: StorybookSettings['background']; avatar: ReactNode; desktop?: ReactNode; onOpenComputer: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [image, setImage] = useState({ url: '', width: 1200, height: 800 });
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(element); return () => observer.disconnect();
  }, []);
  const mobile = size.width > 0 && size.width < 520 && Boolean(background.mobile?.url);
  const layout = mobile ? background.mobile! : background;
  const url = layout.url ? avatarAssetSource(layout.url) : '';
  const ratio = image.url === url ? image.width / image.height : mobile ? 3 / 4 : 3 / 2;
  const width = Math.min(size.width, size.height * ratio);
  const height = width / ratio;
  return <div ref={root} className="avatar-room" data-avatar-room-layout={mobile ? 'mobile' : 'desktop'} style={{ backgroundColor: background.color }}>
    <div className="avatar-room-canvas" style={{ width, height }}>
      {url && <SecureImage src={url} alt="" className="avatar-room-background" loading="eager" onLoad={event => { const img = event.currentTarget; if (img.naturalWidth && img.naturalHeight) setImage({ url, width: img.naturalWidth, height: img.naturalHeight }); }} />}
      <div className="avatar-room-character" style={position(layout.character ?? { x: 8, y: 30, width: 36, height: 66 })}>{avatar}</div>
      {layout.monitor && <div className="avatar-room-monitor" style={position(layout.monitor)} data-avatar-monitor="true">
        <div className="avatar-room-video" aria-hidden="true">{desktop}</div>
        <button type="button" aria-label="Open live computer" title="Open live computer" className="avatar-room-open" onClick={onOpenComputer} />
      </div>}
    </div>
  </div>;
}


/** Move only the existing viewer's bounds; its video, peer and input stay mounted. */
export function useAvatarMonitorPlacement(hostRef: RefObject<HTMLElement | null>, target: HTMLElement | null) {
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host || !target) return;
    const saved = new Map<string, { value: string; priority: string }>();
    const written = new Map<string, string>();
    const set = (name: string, value: string) => {
      if (!saved.has(name)) saved.set(name, { value: host.style.getPropertyValue(name), priority: host.style.getPropertyPriority(name) });
      host.style.setProperty(name, value, 'important');
      written.set(name, host.style.getPropertyValue(name));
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
