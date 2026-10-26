import type { ComputerSetupResourceOffer, ComputerSetupResources } from '../contracts/customer-computer-resources';

export function ComputerSetupAdvancedSettings({ offer, value, disabled, onChange }: {
  offer: ComputerSetupResourceOffer; value: ComputerSetupResources; disabled: boolean;
  onChange(value: ComputerSetupResources): void;
}) {
  const fields = [
    { key: 'cpuCount', label: 'CPU cores', unit: 'cores', step: 1 },
    { key: 'memoryMiB', label: 'Memory', unit: 'MB', step: 256 },
    { key: 'diskGB', label: 'Disk space', unit: 'GB', step: 1 },
  ] as const;
  const invalid = fields.some(({key}) => !Number.isSafeInteger(value[key]) || value[key] < offer.minimum[key] || value[key] > offer.maximum[key]);
  const insufficient = fields.some(({key}) => offer.maximum[key] < offer.minimum[key]);
  return <>
    {insufficient && <p role="alert" className="text-sm text-red-700">Not enough resources are available. Close unused apps or free disk space, then reopen setup. Creation reserves 2 GB of memory and 20 GB of disk space for this computer.</p>}
    <details className="border-y border-neutral-200 py-1 text-left text-sm">
    <summary className="cursor-pointer rounded-sm py-3 font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">Advanced settings</summary>
    <div className="space-y-4 pb-4">
      <p className="leading-6 text-neutral-500">Defaults use a quarter of your CPU cores, memory and remaining disk space, with enough for the operating system.</p>
      <fieldset disabled={disabled || insufficient} className="space-y-3 disabled:opacity-50">
        {fields.map(field => <label key={field.key} className="flex items-center justify-between gap-4">
          <span>{field.label}</span>
          <span className="flex items-center gap-2"><input aria-label={field.label} type="number" required
            min={offer.minimum[field.key]} max={offer.maximum[field.key]} step={field.step} value={Number.isNaN(value[field.key]) ? '' : value[field.key]}
            onChange={event => onChange({ ...value, [field.key]: event.target.valueAsNumber })}
            className="w-24 rounded-lg border border-neutral-300 px-3 py-2 text-right tabular-nums focus:border-neutral-950 focus:outline-none focus:ring-1 focus:ring-neutral-950" />
            <span className="w-10 text-neutral-500">{field.unit}</span></span>
        </label>)}
        <button type="button" className="min-h-11 rounded-md text-neutral-600 underline underline-offset-4 focus-visible:outline focus-visible:outline-2"
          onClick={() => onChange(offer.defaults)}>Reset to recommended</button>
      </fieldset>
      {invalid && !insufficient && <p role="alert" className="text-sm text-red-700">Choose values within the available limits.</p>}
      <p className="text-xs leading-5 text-neutral-500">Disk space grows as your mini computer uses it, up to this limit. Existing mini computers keep their settings.</p>
    </div>
    </details>
  </>;
}
