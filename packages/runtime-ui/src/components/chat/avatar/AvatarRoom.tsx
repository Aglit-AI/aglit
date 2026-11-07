import { useLayoutEffect, useRef, useState, type ReactNode, type CSSProperties } from 'react';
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
