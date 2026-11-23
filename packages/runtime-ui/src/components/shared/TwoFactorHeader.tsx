import { ShieldCheck } from 'lucide-react';

/** The shared header used by Anywhere Access verification and device approval. */
export function TwoFactorHeader({ title, description }: { title: string; description?: string }) {
  return <div className="flex items-center gap-3">
    <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--aglit-color-raised)] text-[var(--aglit-color-text)]">
      <ShieldCheck className="h-5 w-5" />
    </span>
    <div className="min-w-0 space-y-1 break-words">
      <h1 className="text-xl font-semibold text-[var(--aglit-color-text)]">{title}</h1>
      {description && <p className="text-xs text-[var(--aglit-color-secondary)]">{description}</p>}
    </div>
  </div>;
}
