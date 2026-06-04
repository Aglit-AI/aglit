import type { ReactNode } from 'react';

import { ChevronLeft } from 'lucide-react';

import { handleRemoteSurfaceBackNavigation } from '../../utils/mobileEmbed';

interface RemoteMobileSurfaceFrameProps {
  children: ReactNode;
  rotateOnSmallScreen?: boolean;
  showBack?: boolean;
  onBack?: () => void;
}

export function RemoteMobileSurfaceFrame({
  children,
  rotateOnSmallScreen = true,
  showBack = true,
  onBack,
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
          onClick={onBack ?? handleRemoteSurfaceBackNavigation}
          className="fixed left-[max(0.75rem,env(safe-area-inset-left))] top-[max(0.75rem,env(safe-area-inset-top))] z-[2147483647] inline-flex h-11 w-11 items-center justify-center text-white drop-shadow-[0_1px_2px_rgba(2,6,23,0.72)] transition hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-white/80"
          aria-label="Go back"
        >
          <ChevronLeft className="h-7 w-7" aria-hidden="true" />
        </button>
      ) : null}
      <div className="aglit-remote-mobile-surface-content overflow-hidden">{children}</div>
    </div>
  );
}
