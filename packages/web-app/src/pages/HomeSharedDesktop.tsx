import { useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { ChatComposerSendIcon, StreamParticipantCursor } from '@aglit-ai/runtime-ui/homepage-demo';
import './HomeSharedDesktop.css';

export const desktopAgent = 'James (AI)';

export function HomeSharedDesktop({ platform, humanControls, showComposer = true, children }: {
  platform: 'mac' | 'windows';
  humanControls: boolean;
  showComposer?: boolean;
  children: ReactNode;
}) {
  const agent = useRef<HTMLDivElement>(null);
  const [message, setMessage] = useState('');
  const [sent, setSent] = useState('');

  function trackPointer(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerType === 'touch') return;
    const surface = event.currentTarget;
    if (event.target instanceof Element && event.target.closest('.tour-stream-composer')) {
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
    <div className="home-tour-desktop-surface" data-platform={platform} data-owner={humanControls ? 'human' : 'agent'}
      onPointerMove={trackPointer} onPointerLeave={clearPointer} onPointerCancel={clearPointer}>
      <div className="home-tour-desktop-menubar" aria-hidden="true">
        <span>{platform === 'mac' ? 'Finder' : 'Desktop'}</span><span>9:41</span>
      </div>
      <div className="home-tour-desktop-window">
        <div className="home-tour-desktop-window-bar" aria-hidden="true">
          <span className="home-tour-desktop-window-controls"><i /><i /><i /></span>
          <span>Release QA</span>
        </div>
        {children}
      </div>
      {showComposer && sent && <div className="tour-stream-chat-status" role="status">Demo message sent to James: {sent}</div>}
      {showComposer && <form className="tour-stream-composer" aria-label="Chat over desktop stream" onSubmit={event => {
        event.preventDefault();
        if (message.trim()) { setSent(message.trim()); setMessage(''); }
      }}>
        <input aria-label="Message James" placeholder="Message James…" value={message} maxLength={140}
          onChange={event => setMessage(event.target.value)} />
        <button type="submit" aria-label="Send demo message" disabled={!message.trim()}><ChatComposerSendIcon size={15} /></button>
      </form>}
      <div className="home-tour-desktop-presence" aria-hidden="true">
        <div ref={agent} className="home-tour-desktop-cursor home-tour-desktop-cursor--agent">
          <StreamParticipantCursor label={desktopAgent} color="var(--agent-cursor)" />
        </div>
        <div className="home-tour-desktop-cursor home-tour-desktop-cursor--viewer">
          <StreamParticipantCursor label="Maya (AI)" color="var(--viewer-cursor)" />
        </div>
        <div className="home-tour-desktop-cursor home-tour-desktop-cursor--human">
          <StreamParticipantCursor label="mike@aglit.ai" color="var(--human-cursor)" />
        </div>
      </div>
    </div>
  );
}
