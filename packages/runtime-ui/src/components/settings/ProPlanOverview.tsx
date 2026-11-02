import type { CSSProperties } from 'react';
import { Check, Sparkles } from 'lucide-react';

export function UpgradePlanButton({ onClick }: { onClick: () => void }) {
  return <button
    type="button"
    className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-full bg-[#e5f3ff] px-3 text-[13px] font-medium text-[#075985] transition-colors hover:bg-[#d5ebff] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 focus-visible:ring-offset-2"
    style={{ WebkitAppRegion: 'no-drag' } as CSSProperties}
    aria-label="Upgrade to Pro"
    aria-haspopup="dialog"
    onClick={onClick}
  ><Sparkles className="h-3.5 w-3.5" aria-hidden="true" />Upgrade to Pro</button>;
}

export function ProPlanOverview() {
  return <section aria-label="Pro Plan" className="rounded-2xl border border-sky-100 bg-[#f5faff] p-6 text-neutral-950 dark:border-sky-900 dark:bg-sky-950/30 dark:text-neutral-50 sm:p-8">
    <div className="mb-5 flex items-center gap-3">
      <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#e5f3ff] text-[#075985]"><Sparkles className="h-5 w-5" aria-hidden="true" /></span>
      <h3 className="text-2xl font-semibold tracking-tight">Pro Plan</h3>
    </div>
    <p className="max-w-prose text-sm leading-6 text-neutral-600 dark:text-neutral-300">Your computers, wherever you are.</p>
    <ul className="mt-6 space-y-4 text-sm leading-6">
      {[
        ['Anywhere Access', 'Reach your mini computers from other devices.'],
        ['As many devices as you need', 'Set up and configure your Mac and Windows mini computers with one Aglit account.'],
        ['Control from mobile', 'Watch your AI work and take control from the Aglit iOS or Android app.'],
      ].map(([title, description]) => <li key={title} className="flex items-start gap-3">
        <Check className="mt-1 h-4 w-4 shrink-0 text-sky-700 dark:text-sky-300" aria-hidden="true" />
        <div><p className="font-medium">{title}</p><p className="text-neutral-600 dark:text-neutral-400">{description}</p></div>
      </li>)}
    </ul>
  </section>;
}
