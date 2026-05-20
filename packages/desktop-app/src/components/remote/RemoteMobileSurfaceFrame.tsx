import { ChevronLeft } from 'lucide-react';
import type { ReactNode } from 'react';

import { handleRemoteSurfaceBackNavigation } from '../../utils/mobileEmbed';

interface RemoteMobileSurfaceFrameProps {
  children: ReactNode;
  rotateOnSmallScreen?: boolean;
  showBack?: boolean;
}

export function RemoteMobileSurfaceFrame({
  children,
  rotateOnSmallScreen = true,
  showBack = true,
}: RemoteMobileSurfaceFrameProps) {
  return (
    <div
      className="fixed inset-0 z-[9999] h-[100dvh] w-screen overflow-hidden bg-slate-950"
      data-rotate-small={rotateOnSmallScreen ? 'true' : 'false'}
    >
      <style>{`
html,
body,
#root {
  width: 100%;
  height: 100%;
  min-height: 100%;
  overflow: hidden;
  background: #020617;
}

.aglit-remote-mobile-surface-content {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}

@media (orientation: portrait) and (max-width: 639px) {
  [data-rotate-small="true"] .aglit-remote-mobile-surface-content {
    position: absolute;
    left: 0;
    top: 0;
    width: 100dvh;
    height: 100dvw;
    transform: rotate(90deg) translateY(-100%);
    transform-origin: top left;
  }
}
      `}</style>
      {showBack ? (
        <button
          type="button"
          onClick={handleRemoteSurfaceBackNavigation}
          className="fixed left-[max(0.75rem,env(safe-area-inset-left))] top-[max(0.75rem,env(safe-area-inset-top))] z-[2147483647] inline-flex h-11 w-11 items-center justify-center rounded-full border border-slate-500/45 bg-slate-900/90 text-white shadow-[0_8px_24px_rgba(15,23,42,0.32)] backdrop-blur-md transition hover:bg-slate-800/95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-200/80"
          aria-label="Go back"
        >
          <ChevronLeft className="h-6 w-6" aria-hidden="true" />
        </button>
      ) : null}
      <div className="aglit-remote-mobile-surface-content overflow-hidden">{children}</div>
    </div>
  );
}
