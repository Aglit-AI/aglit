export function RemoteWorkspaceLoadingState({
  title = 'Loading workspace',
  subtitle = 'Preparing device context',
}: {
  title?: string;
  subtitle?: string;
}) {
  return (
    <div className="flex min-h-0 w-full flex-1 items-center justify-center px-4 py-4 sm:py-12">
      <div className="flex w-full max-w-[360px] flex-col items-center gap-3 text-center sm:gap-5">
        <div
          className="h-10 w-10 shrink-0 bg-neutral-950 sm:h-14 sm:w-14"
          style={{
            WebkitMaskImage: 'url(/logo-icon.png)',
            maskImage: 'url(/logo-icon.png)',
            WebkitMaskPosition: 'center',
            maskPosition: 'center',
            WebkitMaskRepeat: 'no-repeat',
            maskRepeat: 'no-repeat',
            WebkitMaskSize: 'contain',
            maskSize: 'contain',
          }}
          aria-hidden="true"
        />
        <div className="space-y-1.5">
          <h1 className="text-[17px] font-semibold text-neutral-950">{title}</h1>
          <p className="text-xs text-neutral-500">{subtitle}</p>
        </div>
      </div>
    </div>
  );
}
