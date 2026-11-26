/** Indeterminate activity; no percentage is implied before native totals exist. */
export function CustomerProgressRing({active=true,appearance='light'}:{active?:boolean;appearance?:'light'|'system'}) {
 return <svg aria-hidden="true" viewBox="0 0 32 32" className={`mx-auto h-10 w-10 ${active?'animate-spin motion-reduce:animate-none':''}`} fill="none">
  <circle cx="16" cy="16" r="12" stroke="currentColor" strokeWidth="2" className={appearance==='system'?'text-[var(--aglit-color-border)]':'text-neutral-200'} />
  <path d="M16 4a12 12 0 0 1 12 12" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className={appearance==='system'?'text-[var(--aglit-color-text)]':'text-neutral-950'} />
 </svg>;
}
