import { useEffect, useId, useRef, useState } from 'react';
import { ArrowRight, Download, HardDrive, Monitor, Play, ShieldCheck } from 'lucide-react';
import { parseComputerSetupResources } from '../../../../host-setup-shared/src/contracts/customer-computer-resources';
import { Dialog } from '../Dialog';
import {
  readLocalControlRequirements,
  type ComputerSetupCapabilities,
  type ComputerSetupKind,
  type ControlRequirement,
} from '../../api/computer-setup-capabilities';

const fieldClass = 'mt-1.5 block min-h-10 w-full rounded-xl border border-[var(--aglit-line-soft)] bg-[var(--aglit-color-raised)] px-3 py-2 text-sm text-[var(--aglit-color-text)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring';
const secondaryText = 'text-[var(--aglit-color-secondary)]';
const panelClass = 'rounded-2xl border border-[var(--aglit-line-soft)] bg-[var(--aglit-color-raised)] p-4';
const secondaryButton = 'min-h-10 rounded-xl px-4 text-sm font-medium hover:bg-[var(--aglit-color-raised)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring';
const primaryButton = 'inline-flex min-h-10 items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50';
const namePattern = /^(?!\s)(?!.*\s$)[^\p{Cc}\p{Cf}\u2028\u2029]{1,120}$/u;

const resourceFields = [
  { key: 'cpuCount', label: 'CPU cores', divisor: 1, unit: 'cores' },
  { key: 'memoryMiB', label: 'Memory (GB)', divisor: 1024, unit: 'GB' },
  { key: 'diskGB', label: 'Disk (GB)', divisor: 1, unit: 'GB' },
] as const;

const installSteps = [
  { icon: Download, label: 'Download', description: 'Get the system files.' },
  { icon: HardDrive, label: 'Install', description: 'Set up the new computer.' },
  { icon: Play, label: 'First start', description: 'Open it to finish setup.' },
];

export function AddEmployeeComputerDialog({ kind, capability, onClose }: {
  kind: ComputerSetupKind;
  capability: ComputerSetupCapabilities;
  onClose: () => void;
}) {
  const virtual = kind === 'vm';
  const machine = capability.platform === 'win32' ? 'PC' : 'Mac';
  const offer = capability.resources;
  const [step, setStep] = useState(1);
  const [employeeName, setEmployeeName] = useState('');
  const [computerName, setComputerName] = useState('');
  const [draft, setDraft] = useState(() => ({
    cpuCount: String(offer.defaults.cpuCount), memoryMiB: String(offer.defaults.memoryMiB / 1024), diskGB: String(offer.defaults.diskGB),
  }));
  const root = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const resourceHelpId = useId();
  const formId = useId();
  const namesValid = namePattern.test(employeeName) && namePattern.test(computerName);
  let resourcesValid = false;
  try {
    parseComputerSetupResources({ cpuCount: Number(draft.cpuCount), memoryMiB: Number(draft.memoryMiB) * 1024, diskGB: Number(draft.diskGB) }, offer);
    resourcesValid = (Number(draft.memoryMiB) - offer.minimum.memoryMiB / 1024) * 4 % 1 === 0;
  } catch {
    resourcesValid = false;
  }
  const canContinue = !virtual || (capability.vm.allowed && namesValid && resourcesValid);

  useEffect(() => {
    const dialog = root.current?.closest<HTMLElement>('[role="dialog"]');
    if (!dialog) return;
    dialog.setAttribute('aria-labelledby', titleId);
    heading.current?.focus();
    const trapTab = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const controls = Array.from(dialog.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), a[href]'))
        .filter(element => element.getClientRects().length > 0);
      const first = controls[0];
      const last = controls.at(-1);
      if (event.shiftKey && (document.activeElement === first || document.activeElement === heading.current)) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    dialog.addEventListener('keydown', trapTab);
    return () => dialog.removeEventListener('keydown', trapTab);
  }, [step, titleId]);

  const title = step === 2 ? 'Setup isn’t available in this build yet' : virtual ? 'Choose your virtual computer' : `Get this ${machine} ready`;
  const footer = <div className="flex flex-wrap justify-end gap-2">
    {step === 2 ? <button type="button" className={primaryButton} onClick={onClose}>Close</button> : <>
      <button type="button" className={secondaryButton} onClick={onClose}>Cancel</button>
      <button type="submit" form={formId} className={primaryButton} disabled={!canContinue}>Continue <ArrowRight size={15} aria-hidden="true" /></button>
    </>}
  </div>;

  return <Dialog isOpen onClose={onClose} maxWidth="lg" zIndex={100151} showCloseButton={false} showHeaderIcon={false} footer={footer}>
    <div ref={root} className="space-y-5 text-[var(--aglit-color-text)]">
      <header className="space-y-2">
        <div className="flex items-center justify-between gap-3">
          <span className={`flex items-center gap-2 text-xs font-semibold ${secondaryText}`}>
            {virtual ? <Monitor size={16} aria-hidden="true" /> : <ShieldCheck size={16} aria-hidden="true" />} Computer setup · {step} of 2
          </span>
          <div aria-hidden="true" className="flex gap-1.5">
            <span className="h-1 w-6 rounded-full bg-primary" />
            <span className={`h-1 w-6 rounded-full ${step === 2 ? 'bg-primary' : 'bg-[var(--aglit-line-soft)]'}`} />
          </div>
        </div>
        <h2 ref={heading} id={titleId} tabIndex={-1} className="text-xl font-semibold tracking-tight outline-none">{title}</h2>
        <p className={`text-sm leading-relaxed ${secondaryText}`}>
          {step === 2 ? 'Nothing was installed or changed. Close this window to return to your employees.' : virtual
            ? 'Give your employee a separate workspace on this computer, with its own apps and files.'
            : `An employee on this ${machine} uses your existing browser and desktop. Review what access it needs.`}
        </p>
      </header>
      {step === 1 && <form id={formId} onSubmit={event => { event.preventDefault(); if (canContinue) setStep(2); }} className="space-y-4">
        {virtual ? <>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="min-w-0 text-sm font-medium">Employee name
              <input className={fieldClass} value={employeeName} onChange={event => setEmployeeName(event.target.value)} placeholder="e.g. Casey" maxLength={120} required />
            </label>
            <label className="min-w-0 text-sm font-medium">Computer name
              <input className={fieldClass} value={computerName} onChange={event => setComputerName(event.target.value)} placeholder="e.g. Casey’s computer" maxLength={120} required />
            </label>
          </div>
          {((employeeName && !namePattern.test(employeeName)) || (computerName && !namePattern.test(computerName))) &&
            <p role="status" className={`text-sm ${secondaryText}`}>Use printable names without spaces at the beginning or end.</p>}
          <fieldset className={`${panelClass} min-w-0`} aria-describedby={resourceHelpId}>
            <h3 className="text-sm font-semibold">Computer resources</h3>
            <p id={resourceHelpId} className={`mb-3 mt-1 text-xs leading-relaxed ${secondaryText}`}>
              {capability.resourcesMeasured ? 'These limits reflect what is available on this host.' : 'These are starting sizes. This build could not measure available host resources.'} Leave room for the apps you use on this computer.
            </p>
            <div className="grid gap-3 min-[440px]:grid-cols-3">
              {resourceFields.map(({ key, label, divisor, unit }) => <label key={key} className="min-w-0 text-sm font-medium">{label}
                <input className={fieldClass} type="number" step={key === 'memoryMiB' ? 0.25 : 1} min={offer.minimum[key] / divisor} max={offer.maximum[key] / divisor}
                  value={draft[key]} onChange={event => setDraft(previous => ({ ...previous, [key]: event.target.value }))} required />
                <span className={`mt-1 block text-xs font-normal ${secondaryText}`}>{offer.minimum[key] / divisor}–{offer.maximum[key] / divisor} {unit}</span>
              </label>)}
            </div>
            {!resourcesValid && <p role="status" className={`mt-3 text-xs ${secondaryText}`}>Choose values within the ranges shown. Memory can change in 0.25 GB steps.</p>}
          </fieldset>
          {(capability.vm.reason || capability.startReason) && <div role="status" className={panelClass}>
            <h3 className="text-sm font-semibold">{capability.vm.reason ? 'Virtual computer unavailable' : 'First start has to wait'}</h3>
            <p className={`mt-1 text-sm ${secondaryText}`}>{capability.vm.reason || capability.startReason}</p>
            <p className={`mt-1 text-sm ${secondaryText}`}>{capability.vm.reason ? 'Close setup and try again when this computer is ready.' : 'In the full setup, you can add this computer stopped and start it after stopping one of the running computers.'}</p>
          </div>}
          <section aria-label="What happens next" className="space-y-2">
            <h3 className="text-sm font-semibold">What happens next</h3>
            <ol className="grid gap-2 min-[440px]:grid-cols-3">
              {installSteps.map(({ icon: Icon, label, description }) => <li key={label} className={`${panelClass} !p-3`}>
                <span className="flex items-center gap-2 text-sm font-medium"><Icon size={14} aria-hidden="true" />{label}</span>
                <span className={`mt-1 block text-xs ${secondaryText}`}>{description}</span>
              </li>)}
            </ol>
          </section>
        </> : <LocalRequirements platform={capability.platform} />}
      </form>}
    </div>
  </Dialog>;
}

function LocalRequirements({ platform }: { platform: ComputerSetupCapabilities['platform'] }) {
  const [requirements, setRequirements] = useState<ControlRequirement[]>([]);
  const [attempt, setAttempt] = useState(0);
  const [checking, setChecking] = useState(true);
  const [opening, setOpening] = useState<ControlRequirement['permission']>();
  const [actionMessage, setActionMessage] = useState('');
  useEffect(() => {
    let current = true;
    setChecking(true);
    void readLocalControlRequirements(platform).then(nextRequirements => {
      if (!current) return;
      setRequirements(nextRequirements);
      setChecking(false);
    });
    return () => { current = false; };
  }, [platform, attempt]);

  async function openPermissionSettings(permission: NonNullable<ControlRequirement['permission']>) {
    setOpening(permission);
    setActionMessage('');
    try {
      const result = await window.electronAPI?.requestMacOSPermission?.(permission);
      if (result?.granted) setAttempt(count => count + 1);
      else if (result?.openedSettings) setActionMessage('After changing the permission in System Settings, choose Check again.');
      else setActionMessage('Open System Settings using the path below, then choose Check again.');
    } catch {
      setActionMessage('Open System Settings using the path below, then choose Check again.');
    } finally {
      setOpening(undefined);
    }
  }

  return <section className="space-y-2" aria-label="Control permissions">
    <div className="flex flex-wrap items-center justify-between gap-x-3">
      <h3 className="text-sm font-semibold">Control permissions</h3>
      <button type="button" disabled={checking} className={`${secondaryButton} !px-2 disabled:opacity-50`} onClick={() => setAttempt(count => count + 1)}>Check again</button>
    </div>
    <p role="status" className={`text-xs ${secondaryText}`}>
      {checking ? 'Checking this computer…' : 'Allow access marked Missing. Items marked Required need to be checked manually.'}
    </p>
    {actionMessage && <p role="status" className={`text-xs ${secondaryText}`}>{actionMessage}</p>}
    <ul className="space-y-2">
      {requirements.map(({ label, state, description, permission }) => <li key={label} className={panelClass}>
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <span className="text-sm font-medium">{label}</span>
          <span className={`rounded-full border border-[var(--aglit-line-soft)] px-2 py-0.5 text-xs font-semibold ${state === 'Missing' ? 'text-[var(--aglit-color-danger)]' : secondaryText}`}>{state}</span>
        </div>
        <p className={`mt-1 text-xs leading-relaxed ${secondaryText}`}>{description}</p>
        {permission && state !== 'Granted' && window.electronAPI?.requestMacOSPermission &&
          <button type="button" aria-label={`Open System Settings for ${label}`} disabled={Boolean(opening)} className={`${secondaryButton} -ml-2 mt-1 !px-2 underline disabled:opacity-50`}
            onClick={() => void openPermissionSettings(permission)}>{opening === permission ? 'Opening…' : 'Open System Settings'}</button>}
      </li>)}
    </ul>
  </section>;
}
