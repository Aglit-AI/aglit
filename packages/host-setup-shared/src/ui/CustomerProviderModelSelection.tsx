import type { ReactNode } from 'react';
import { availableProviderChoices, type ProviderSelectionOption, type ProviderSelectionModel } from '../contracts/provider-selection';
import { CustomerSetupModelSelect, CustomerSetupProviderButton, type CustomerSetupAppearance } from './CustomerSetupFields';

/** Shared selector; adapters retain authentication, account custody and catalog loading. */
export function CustomerProviderModelSelection({ providers, provider, onProviderChange, models, model,
  onModelChange, disabled = false, showModels = true, optionalModel = false, appearance = 'light', layout = 'row', compact = false, children, icon,
}: {
  providers: readonly ProviderSelectionOption[]; provider: string | null; onProviderChange(id: string): void;
  models: readonly ProviderSelectionModel[]; model: string; onModelChange(id: string): void;
  disabled?: boolean; showModels?: boolean; optionalModel?: boolean; appearance?: CustomerSetupAppearance;
  children?: ReactNode; icon?(id: string): ReactNode; layout?: 'row' | 'grid'; compact?: boolean;
}) {
  const choices = availableProviderChoices(providers)
    .sort((first, second) => Number(second.id === 'codex') - Number(first.id === 'codex'));
  const modelSelect = <CustomerSetupModelSelect fullWidth={!compact} mobile={compact} appearance={appearance} value={model}
    disabled={disabled || !models.length} onChange={onModelChange}>
    <option value="">Choose a model</option>
    {models.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
  </CustomerSetupModelSelect>;
  return <div className={compact ? 'mx-auto w-full max-w-sm space-y-3' : 'space-y-7'}>
    <div role="radiogroup" aria-label="AI provider" className={layout === 'grid'
      ? `grid min-w-0 grid-cols-2 ${compact ? 'gap-2' : 'gap-x-8 gap-y-5 pb-2 pt-3'}`
      : 'flex min-w-0 flex-nowrap gap-3 overflow-x-auto pb-2 pt-3 [&>button]:w-28 [&>button]:shrink-0'}
      onKeyDown={event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
        if (!buttons.length) return;
        event.preventDefault();
        const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 :
          (current + (event.key === 'ArrowLeft' ? -1 : 1) + buttons.length) % buttons.length;
        buttons[next].focus();
      }}>
      {choices.map(option => <CustomerSetupProviderButton key={option.id} id={option.id} label={option.label}
        connected={Boolean(option.connected)} selected={provider === option.id} unsupported={false}
        accountSetupRequired={Boolean(option.accountSetupRequired)} disabled={disabled}
        appearance={appearance} compact={compact} icon={icon?.(option.id)} onSelect={() => onProviderChange(option.id)} />)}
    </div>
    {children}
    {showModels && (optionalModel && models.some(item => item.id === model)
      ? <details className="mx-auto w-full max-w-sm text-left"><summary className={`cursor-pointer text-sm ${appearance === 'system' ? 'text-[var(--aglit-color-secondary)]' : 'text-neutral-500'}`}>Change model</summary><div className="pt-3">{modelSelect}</div></details>
      : modelSelect)}
  </div>;
}
