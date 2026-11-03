import { useEffect, useState } from 'react';

export function customerWindowsSetupPhaseLabel(phase: string | undefined, downloadedBytes?: number): string | undefined {
  if (phase === 'waiting for Windows guest enrollment') return 'Windows is finishing setup and connecting to Aglit…';
  if (phase === 'Windows guest enrolled') return 'Windows is ready';
  if (typeof downloadedBytes === 'number' && Number.isFinite(downloadedBytes) && downloadedBytes > 0 &&
      (phase === 'Checking your computer…' || phase === 'Downloading and verifying Windows…')) {
    return `Downloading Windows… · ${Math.floor(downloadedBytes / 1024 / 1024).toLocaleString()} MB received`;
  }
  return phase;
}

const installationSteps = ['Prepare Windows', 'Start mini computer', 'Connect to Aglit'];
const activationSteps = ['Prepare desktop', 'Install Aglit', 'Connect AI and browser'];
function currentStep(phase: string | undefined, activation: boolean): number | undefined {
  if (activation) {
    if (phase === 'Connecting your AI and browser…') return 2;
    if (phase === 'Preparing your selected Codex account…' || phase === 'Installing Aglit Desktop…') return 1;
    if (phase === 'Preparing automatic Windows sign-in…' || phase === 'Checking the Windows desktop session…') return 0;
    return undefined;
  }
  if (phase === 'waiting for Windows guest enrollment' || phase === 'installing-windows') return 2;
  if (phase === 'Starting your mini computer…') return 1;
  if (phase === 'Windows guest enrolled') return installationSteps.length;
  if (['Checking your computer…', 'Downloading and verifying Windows…', 'Verifying your Windows download…', 'Preparing Windows…'].includes(phase ?? '')) return 0;
  return undefined;
}

/** Show observed native milestones and elapsed time, never simulated percentages. */
export function CustomerWindowsSetupProgress({ phase, activation = false }: { phase?: string; activation?: boolean }) {
  const [elapsed, setElapsed] = useState(0);
  const step = currentStep(phase, activation);
  const steps = activation ? activationSteps : installationSteps;
  useEffect(() => {
    if (!phase) return;
    const started = Date.now();
    setElapsed(0);
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [phase, activation]);
  if (!phase) return null;
  return <div className="mx-auto max-w-xs space-y-4 text-sm">
    {step !== undefined && <ol aria-label="Mini computer setup progress" className="space-y-2 text-left">
      {steps.map((label, index) => <li key={label} aria-current={index === step ? 'step' : undefined}
        className={`flex items-center gap-3 ${index > step ? 'text-neutral-400' : 'text-neutral-700'}`}>
        <span aria-hidden="true" className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-xs ${index < step ? 'border-neutral-950 bg-neutral-950 text-white' : index === step ? 'border-neutral-600 text-neutral-950' : 'border-neutral-200'}`}>
          {index < step ? '✓' : index + 1}
        </span>
        <span>{index < step && <span className="sr-only">Complete: </span>}{label}</span>
      </li>)}
    </ol>}
    {!activation && step === 2 && <p className="text-left leading-6 text-neutral-500">Your mini computer has started. Windows may restart while Aglit finishes connecting.</p>}
    <p aria-live="off" className="tabular-nums text-neutral-400">Time on this step: {Math.floor(elapsed / 60)}m {String(elapsed % 60).padStart(2, '0')}s</p>
  </div>;
}
