import type { CSSProperties } from 'react';
import { Sparkles } from 'lucide-react';

export function UpgradePlanButton({ onClick, className = 'inline-flex' }: { onClick: () => void; className?: string }) {
  return <button
    type="button"
    className={`${className} h-8 shrink-0 items-center justify-center gap-1.5 rounded-full bg-[#e5f3ff] px-3 text-[13px] font-medium text-[#075985] transition-colors hover:bg-[#d5ebff] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 focus-visible:ring-offset-2`}
    style={{ WebkitAppRegion: 'no-drag' } as CSSProperties}
    aria-label="Upgrade to Pro"
    aria-haspopup="dialog"
    onClick={onClick}
  ><Sparkles className="h-3.5 w-3.5" aria-hidden="true" />Upgrade to Pro</button>;
}
