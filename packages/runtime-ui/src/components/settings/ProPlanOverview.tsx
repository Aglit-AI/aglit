import type { CSSProperties } from 'react';
import { Sparkles } from 'lucide-react';

export function UpgradePlanButton({ onClick, className = 'inline-flex' }: { onClick: () => void; className?: string }) {
  return <button
    type="button"
    className={`aglit-upgrade-button ${className} h-8 shrink-0 items-center justify-center gap-1.5 rounded-full px-3 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--aglit-color-focus)] focus-visible:ring-offset-2`}
    style={{ WebkitAppRegion: 'no-drag' } as CSSProperties}
    aria-label="Upgrade"
    aria-haspopup="dialog"
    onClick={onClick}
  ><Sparkles className="h-3.5 w-3.5" aria-hidden="true" />Upgrade</button>;
}
