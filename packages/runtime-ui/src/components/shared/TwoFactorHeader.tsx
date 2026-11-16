import { ShieldCheck } from 'lucide-react';

/** The shared header used by Anywhere Access verification and device approval. */
export function TwoFactorHeader({ title, description }: { title: string; description?: string }) {
  return <div className="flex items-center gap-3">
    <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-neutral-100 text-neutral-700">
      <ShieldCheck className="h-5 w-5" />
    </span>
    <div className="min-w-0 space-y-1 break-words">
      <h1 className="text-xl font-semibold text-neutral-950">{title}</h1>
      {description && <p className="text-xs text-neutral-600">{description}</p>}
    </div>
  </div>;
}
