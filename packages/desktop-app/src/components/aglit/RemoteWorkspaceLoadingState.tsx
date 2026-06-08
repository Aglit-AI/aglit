import { Loader2 } from 'lucide-react';

export function RemoteWorkspaceLoadingState({
  title = 'Loading workspace',
  subtitle = 'Preparing device context',
}: {
  title?: string;
  subtitle?: string;
}) {
  return (
    <div className="flex min-h-[420px] w-full flex-1 items-center justify-center px-4 py-12">
      <div className="flex w-full max-w-[420px] flex-col items-center gap-5 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-sky-300/20 bg-sky-300/[0.08] text-sky-200 shadow-[0_18px_46px_-34px_rgba(56,189,248,0.85)]">
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
        </div>
        <div className="space-y-1.5">
          <h1 className="text-[17px] font-semibold text-slate-50">{title}</h1>
          <p className="text-xs text-slate-400">{subtitle}</p>
        </div>
        <div className="grid w-full gap-2" aria-hidden="true">
          <div className="h-11 animate-pulse rounded-xl border border-white/[0.06] bg-white/[0.05]" />
          <div className="grid grid-cols-3 gap-2">
            <div className="h-20 animate-pulse rounded-xl border border-white/[0.06] bg-white/[0.045]" />
            <div className="h-20 animate-pulse rounded-xl border border-white/[0.06] bg-white/[0.045]" />
            <div className="h-20 animate-pulse rounded-xl border border-white/[0.06] bg-white/[0.045]" />
          </div>
        </div>
      </div>
    </div>
  );
}
