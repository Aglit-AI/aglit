import type { ReactNode } from 'react';
import { customerProviderImages } from './customerProviderImages';
import type { CustomerLocalProvider } from '../contracts/customer-local-setup-contract';

export const customerProviderLabels: Record<CustomerLocalProvider, string> = { codex: 'ChatGPT / Codex', grok: 'Grok', muse: 'Muse', antigravity: 'Antigravity', claude: 'Claude' };

export const customerSetupButtonLayout = 'min-h-12 rounded-xl border border-neutral-200 px-5 py-3 text-sm font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-neutral-950 disabled:cursor-not-allowed disabled:opacity-40';
export const customerSetupButton = `${customerSetupButtonLayout} bg-white text-neutral-950 hover:bg-neutral-50`;
export const customerSetupPrimaryButton = `${customerSetupButtonLayout} border-neutral-950 bg-neutral-950 text-white hover:border-neutral-800 hover:bg-neutral-800`;
/** Appearance-token variants for surfaces that follow the system light/dark setting. */
export type CustomerSetupAppearance = 'light' | 'dark' | 'system';
const customerSetupSystemButtonLayout = 'min-h-12 rounded-xl border px-5 py-3 text-sm font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--aglit-color-focus)] disabled:cursor-not-allowed disabled:opacity-40';
export const customerSetupSystemButton = `${customerSetupSystemButtonLayout} border-[var(--aglit-color-border)] bg-[var(--aglit-color-surface)] text-[var(--aglit-color-text)] hover:bg-[var(--aglit-color-raised)]`;
export const customerSetupSystemPrimaryButton = `${customerSetupSystemButtonLayout} border-[var(--aglit-color-primary)] bg-[var(--aglit-color-primary)] text-[var(--aglit-color-on-primary)] hover:opacity-90`;
export function CustomerSetupNameInput({ value, onChange, appearance = 'light' }: { value: string; onChange(value: string): void; appearance?: CustomerSetupAppearance }) {
  return <label className="block"><span className="sr-only">Name</span><input className={`block w-full rounded-xl border px-4 py-4 text-center text-2xl font-medium tracking-tight transition-colors focus:outline-none focus:ring-4 ${appearance === 'system' ? 'border-[var(--aglit-color-border)] bg-[var(--aglit-color-raised)] text-[var(--aglit-color-text)] focus:border-[var(--aglit-color-focus)] focus:bg-[var(--aglit-color-surface)] focus:ring-[rgb(var(--aglit-color-focus-rgb)/0.18)]' : 'border-neutral-200 bg-neutral-50 focus:border-neutral-400 focus:bg-white focus:ring-neutral-100'}`}
    value={value} maxLength={100} onChange={event => onChange(event.target.value)} /></label>;
}
export function CustomerSetupModelSelect({ value, onChange, disabled, children, mobile = false, fullWidth = false, appearance = 'light' }: { value: string; onChange(value: string): void; disabled: boolean; children: ReactNode; mobile?: boolean; fullWidth?: boolean; appearance?: CustomerSetupAppearance }) {
  return <label className={`aglit-setup-step block text-left text-sm ${appearance === 'system' ? 'text-[var(--aglit-color-secondary)]' : appearance === 'dark' ? 'text-slate-300' : 'text-neutral-500'} ${fullWidth ? 'w-full' : 'mx-auto max-w-sm'}`}>Model<select className={`mt-2 block w-full rounded-xl border ${appearance === 'system' ? 'border-[var(--aglit-color-border)] bg-[var(--aglit-color-surface)] text-[var(--aglit-color-text)] focus:border-[var(--aglit-color-focus)] focus:ring-[rgb(var(--aglit-color-focus-rgb)/0.18)]' : appearance === 'dark' ? 'border-slate-600 bg-slate-900 text-slate-100 focus:border-neutral-400 focus:ring-neutral-100' : 'border-neutral-200 bg-white text-neutral-950 focus:border-neutral-400 focus:ring-neutral-100'} px-4 py-3 ${mobile ? 'text-base' : 'text-sm'} transition-colors focus:outline-none focus:ring-4`}
    disabled={disabled} value={value} onChange={event => onChange(event.target.value)}>{children}</select></label>;
}
export function CustomerSetupProviderButton({ id, label, connected, selected, unsupported, accountSetupRequired, disabled, onSelect, unavailableLabel, icon, appearance = 'light', compact = false }: {
  id: string; label: string; connected: boolean; selected: boolean; unsupported: boolean; accountSetupRequired: boolean; disabled: boolean; onSelect(): void; unavailableLabel?: string; icon?: ReactNode; appearance?: CustomerSetupAppearance; compact?: boolean;
}) {
  const layout = compact
    ? 'min-h-14 gap-2 rounded-xl px-3 py-2 text-left'
    : 'flex-col justify-center gap-3 rounded-2xl px-1 py-5';
  const monochrome = id === 'codex' || id === 'grok';
  const imageAppearance = appearance === 'system' && monochrome ? '[html.dark_&]:invert' : '';
  const imageShape = id === 'codex' ? appearance === 'system' ? 'scale-125 mix-blend-multiply [html.dark_&]:mix-blend-screen' : 'scale-125'
    : id === 'claude' ? 'rounded-[24%]' : id === 'antigravity' ? 'scale-150' : '';
  return <button type="button" role="radio" aria-checked={selected}
    aria-label={`${id === 'codex' ? 'ChatGPT' : label}${unsupported ? ', unavailable' : connected ? ', enabled' : id !== 'codex' && accountSetupRequired ? ', account setup required' : ''}`}
    disabled={disabled} className={`relative flex items-center border text-xs ${layout} transition duration-200 motion-safe:hover:-translate-y-0.5 motion-safe:active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500 focus-visible:ring-offset-2 disabled:opacity-50 ${appearance === 'system' ? selected ? 'border-[var(--aglit-color-text)] bg-[var(--aglit-color-raised)]' : compact ? 'border-[var(--aglit-color-border)] bg-[var(--aglit-color-surface)] hover:bg-[var(--aglit-color-raised)]' : 'border-transparent hover:border-[var(--aglit-color-border)] hover:bg-[var(--aglit-color-raised)]' : appearance === 'dark' ? selected ? 'border-slate-300 bg-slate-800' : 'border-transparent hover:border-slate-600 hover:bg-slate-800' : selected ? 'border-neutral-950 bg-neutral-50' : 'border-transparent hover:border-neutral-200 hover:bg-neutral-50'}`}
    onClick={onSelect}>
    <span className="flex h-8 w-8 shrink-0 items-center justify-center [&>svg]:h-8 [&>svg]:w-8 [&>img]:h-8 [&>img]:w-8">{icon ?? <img src={customerProviderImages[id as CustomerLocalProvider]} alt="" className={`h-8 w-8 object-contain ${imageShape} ${imageAppearance}`} />}</span>
    <span className={`font-medium ${appearance === 'system' ? 'text-[var(--aglit-color-text)]' : appearance === 'dark' ? 'text-slate-100' : 'text-neutral-950'}`}>{id === 'codex' ? 'ChatGPT' : label}</span>
    {compact ? connected && <span aria-hidden="true" title="Enabled" className="ml-auto text-sm font-semibold text-[var(--aglit-color-success)]">✓</span> :
      <span className="flex h-4 items-center">{connected ? <span aria-hidden="true" className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-700">Enabled</span> : unavailableLabel ? <span className={`text-[10px] ${appearance === 'system' ? 'text-[var(--aglit-color-secondary)]' : 'text-neutral-500'}`}>{unavailableLabel}</span> : null}</span>}
  </button>;
}
