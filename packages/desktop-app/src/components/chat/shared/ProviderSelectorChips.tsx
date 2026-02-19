import type { Provider } from '@aglit-ai/types';

export interface ProviderSelectorOption {
  value: Provider;
  label: string;
  iconSrc?: string;
}

type ProviderSelectorChipsProps = {
  label?: string;
  options: ProviderSelectorOption[];
  value: Provider;
  disabled?: boolean;
  onChange?: (provider: Provider) => void;
};

export function ProviderSelectorChips({
  label,
  options,
  value,
  disabled = false,
  onChange,
}: ProviderSelectorChipsProps) {
  return (
    <div className="flex flex-col gap-2">
      {label ? (
        <span className="text-xs font-semibold text-slate-300 uppercase tracking-wide">
          {label}
        </span>
      ) : null}
      <div className="flex gap-2 flex-wrap">
        {options.map(option => (
          <button
            key={option.value}
            type="button"
            disabled={disabled}
            onClick={() => onChange?.(option.value)}
            className={`px-3 py-2 rounded-lg border text-xs font-semibold transition-colors ${
              value === option.value
                ? 'border-blue-400/70 bg-blue-500/20 text-blue-100 shadow-[0_0_14px_rgba(59,130,246,0.25)]'
                : 'border-slate-600/60 bg-slate-800/60 text-slate-200 hover:border-blue-400/40 hover:text-blue-100'
            } disabled:cursor-not-allowed disabled:opacity-60`}
          >
            <span className="inline-flex items-center gap-1.5">
              {option.iconSrc ? (
                <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded bg-white/90 p-0.5">
                  <img src={option.iconSrc} alt="" className="h-full w-full object-contain" />
                </span>
              ) : null}
              <span>{option.label}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
