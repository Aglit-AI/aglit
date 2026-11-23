interface OneTimeCodeFieldProps {
  inputId?: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  resendLabel: string;
  resendPendingLabel: string;
  onResend: () => void;
  resendDisabled?: boolean;
  resending?: boolean;
  disabled?: boolean;
  placeholder?: string;
  maxLength?: number;
  autoComplete?: string;
  labelClassName?: string;
  resendClassName?: string;
  inputClassName?: string;
}

export function OneTimeCodeField({
  inputId,
  label,
  value,
  onChange,
  resendLabel,
  resendPendingLabel,
  onResend,
  resendDisabled = false,
  resending = false,
  disabled = false,
  placeholder = '000000',
  maxLength = 6,
  autoComplete = 'one-time-code',
  labelClassName = 'text-[var(--aglit-color-secondary)]',
  resendClassName = 'text-[var(--aglit-color-secondary)] hover:text-[var(--aglit-color-text)]',
  inputClassName = 'border-[var(--aglit-line-soft)] bg-[var(--aglit-color-raised)] text-[var(--aglit-color-text)] focus:border-[var(--aglit-color-focus)] focus:ring-[var(--aglit-color-focus)]',
}: OneTimeCodeFieldProps) {
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label
          htmlFor={inputId}
          className={`text-xs font-semibold uppercase tracking-[0.15em] ${labelClassName}`}
        >
          {label}
        </label>
        <button
          type="button"
          onClick={onResend}
          disabled={resendDisabled}
          className={`whitespace-nowrap text-[11px] font-semibold uppercase tracking-[0.2em] transition disabled:cursor-not-allowed disabled:opacity-50 ${resendClassName}`}
        >
          {resending ? resendPendingLabel : resendLabel}
        </button>
      </div>
      <input
        id={inputId}
        type="text"
        inputMode="numeric"
        pattern="[0-9]*"
        autoComplete={autoComplete}
        placeholder={placeholder}
        value={value}
        onChange={event => onChange(event.target.value)}
        maxLength={maxLength}
        disabled={disabled}
        className={`w-full rounded-2xl border px-4 py-3 text-center text-2xl font-semibold tracking-[0.4em] shadow-inner focus:outline-none focus:ring-2 disabled:opacity-60 ${inputClassName}`}
      />
    </div>
  );
}
