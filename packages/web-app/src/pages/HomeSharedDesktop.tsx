import { useRef, type PointerEvent, type ReactNode } from 'react';
import { BatteryFull, Compass, Folder, Settings, Terminal, Wifi } from 'lucide-react';
import { ChatComposerSendIcon, DesktopPlatformIcon, StreamParticipantCursor } from '@aglit-ai/runtime-ui/homepage-demo';
import './HomeSharedDesktop.css';

export const desktopAgent = 'James (SI)';

export function HomeSharedDesktop({ platform, humanControls, showComposer = true, composerContext, employeeName = 'James', windowAddress, children }: {
  platform: 'mac' | 'windows';
  humanControls: boolean;
  showComposer?: boolean;
  composerContext?: ReactNode;
  employeeName?: string;
  windowAddress?: string;
  children: ReactNode;
}) {
  const agent = useRef<HTMLDivElement>(null);

  function trackPointer(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerType === 'touch') return;
    const surface = event.currentTarget;
    if (event.target instanceof Element && event.target.closest('.home-tour-desktop-composer')) {
      clearPointer(event);
      return;
    }
    const bounds = surface.getBoundingClientRect();
    const agentPosition = agent.current?.getBoundingClientRect();
    const nearby = agentPosition && Math.hypot(event.clientX - agentPosition.left, event.clientY - agentPosition.top) <= 42;
    surface.style.setProperty('--pointer-x', `${Math.max(0, Math.min(bounds.width, event.clientX - bounds.left))}px`);
    surface.style.setProperty('--pointer-y', `${Math.max(0, Math.min(bounds.height, event.clientY - bounds.top))}px`);
    surface.dataset.pointer = 'true';
    surface.dataset.nearAgent = nearby ? 'true' : 'false';
    surface.dataset.pointerRight = event.clientX - bounds.left > bounds.width - 140 ? 'true' : 'false';
  }

  function clearPointer(event: PointerEvent<HTMLDivElement>) {
    delete event.currentTarget.dataset.pointer;
    delete event.currentTarget.dataset.nearAgent;
    delete event.currentTarget.dataset.pointerRight;
  }

  return (
    <div className="home-tour-desktop-surface" data-platform={platform} data-owner={humanControls ? 'human' : 'agent'} data-has-composer={showComposer}
      onPointerMove={trackPointer} onPointerLeave={clearPointer} onPointerCancel={clearPointer}>
      <div className="home-tour-desktop-menubar" aria-hidden="true">
        <span className="home-tour-desktop-menu-items">
          {platform === 'mac' && <DesktopPlatformIcon platform="apple" width={12} height={12} />}
          <strong>{platform === 'mac' ? (windowAddress ? 'Safari' : 'Finder') : 'Desktop'}</strong>
          {platform === 'mac' && <><span>File</span><span>Edit</span><span>View</span></>}
        </span>
        <span className="home-tour-desktop-system"><Wifi size={11} /><BatteryFull size={12} /><time>9:41</time></span>
      </div>
      <div className="home-tour-desktop-window">
        <div className="home-tour-desktop-window-bar" aria-hidden="true">
          <span className="home-tour-desktop-window-controls"><i /><i /><i /></span>
          {windowAddress ? <span className="home-tour-desktop-window-address">{windowAddress}</span> : <span>Release QA</span>}
        </div>
        {children}
      </div>
      {!showComposer && <div className="home-tour-desktop-dock" aria-hidden="true">
        <span><Compass size={12} /></span><span><Folder size={12} /></span>
        <span><Terminal size={12} /></span><span><Settings size={12} /></span>
      </div>}
      {showComposer && <div className="home-tour-desktop-composer">
        <HomeStreamComposer employeeName={employeeName}>{composerContext}</HomeStreamComposer>
      </div>}
      <div className="home-tour-desktop-presence" aria-hidden="true">
        <div ref={agent} className="home-tour-desktop-cursor home-tour-desktop-cursor--agent">
          <StreamParticipantCursor label={desktopAgent} color="var(--agent-cursor)" />
        </div>
        <div className="home-tour-desktop-cursor home-tour-desktop-cursor--viewer">
          <StreamParticipantCursor label="Maya (SI)" color="var(--viewer-cursor)" />
        </div>
        <div className="home-tour-desktop-cursor home-tour-desktop-cursor--human">
          <StreamParticipantCursor label="sam@example.com" color="var(--human-cursor)" />
        </div>
      </div>
    </div>
  );
}

export function HomeStreamComposer({ employeeName, children }: { employeeName: string; children?: ReactNode }) {
  return (
    <div className="home-tour-stream-dock">
      {children}
      <div className="tour-stream-composer" role="group" aria-label="Chat composer preview">
        <input aria-label={`Message ${employeeName}`} placeholder={`Message ${employeeName}…`} readOnly />
        <button type="button" aria-label="Send message" disabled><ChatComposerSendIcon size={15} /></button>
      </div>
    </div>
  );
}
