import { ReactNode, useEffect, useRef, useState } from 'react';

import { AgentScenario } from '@aglit-ai/types';
import { ChevronDown } from 'lucide-react';

interface ScenarioLaunchButtonProps {
  label: string;
  icon?: ReactNode;
  scenarios?: AgentScenario[];
  onLaunchDefault: () => void | Promise<void>;
  onLaunchScenario?: (scenario: AgentScenario) => void | Promise<void>;
  disabled?: boolean;
  buttonClassName?: string;
  caretButtonClassName?: string;
  containerClassName?: string;
  singleButtonClassName?: string;
}

export function ScenarioLaunchButton({
  label,
  icon,
  scenarios = [],
  onLaunchDefault,
  onLaunchScenario,
  disabled = false,
  buttonClassName = '',
  caretButtonClassName = '',
  containerClassName = '',
  singleButtonClassName,
}: ScenarioLaunchButtonProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const visibleScenarios = scenarios.filter(
    scenario => (scenario as any).isVisibleInDropdown !== false
  );
  const hasScenarios = visibleScenarios.length > 0;

  useEffect(() => {
    if (!open) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (!containerRef.current) return;
      if (!containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [open]);

  const handleScenarioSelect = async (scenario: AgentScenario) => {
    setOpen(false);
    await onLaunchScenario?.(scenario);
  };

  return (
    <div className={`relative inline-flex ${containerClassName}`.trim()} ref={containerRef}>
      <button
        type="button"
        onClick={() => void onLaunchDefault()}
        disabled={disabled}
        className={hasScenarios ? buttonClassName : singleButtonClassName || buttonClassName}
      >
        {icon}
        {label}
      </button>
      {hasScenarios ? (
        <button
          type="button"
          disabled={disabled}
          onClick={() => setOpen(prev => !prev)}
          className={caretButtonClassName || buttonClassName}
          aria-expanded={open}
          aria-label={`${label} scenarios`}
        >
          <ChevronDown className="h-4 w-4" />
        </button>
      ) : null}

      {open && hasScenarios ? (
        <div className="absolute right-0 top-full z-30 mt-1 w-64 overflow-hidden rounded-xl border border-slate-800 bg-slate-900 shadow-xl">
          <div className="max-h-64 overflow-y-auto divide-y divide-slate-800">
            {visibleScenarios.map(scenario => (
              <button
                key={scenario.id}
                type="button"
                onClick={() => void handleScenarioSelect(scenario)}
                className="w-full px-3 py-2 text-left text-sm text-slate-100 hover:bg-slate-800 transition"
              >
                <div className="font-semibold">{scenario.name}</div>
                <div className="text-xs text-slate-400 mt-0.5">
                  Entry: {scenario.entryPoint || 'main.ts'}
                </div>
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
