import { ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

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
  enableDropdown?: boolean;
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
  enableDropdown = true,
}: ScenarioLaunchButtonProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [dropdownStyle, setDropdownStyle] = useState<{ top: number; left: number } | null>(null);
  const visibleScenarios = scenarios.filter(
    scenario => (scenario as any).isVisibleInDropdown === true
  );
  const hasScenarios = enableDropdown && visibleScenarios.length > 0;
  const dropdownWidth = 256; // matches w-64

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

  const updateDropdownPosition = () => {
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const left = Math.max(8, rect.right + window.scrollX - dropdownWidth);
    const top = rect.bottom + window.scrollY + 6;
    setDropdownStyle({ top, left });
  };

  useLayoutEffect(() => {
    if (!open) {
      setDropdownStyle(null);
      return;
    }
    updateDropdownPosition();
    const handle = () => updateDropdownPosition();
    window.addEventListener('resize', handle);
    window.addEventListener('scroll', handle, true);
    return () => {
      window.removeEventListener('resize', handle);
      window.removeEventListener('scroll', handle, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, scenarios.length]);

  const handleScenarioSelect = async (scenario: AgentScenario) => {
    setOpen(false);
    await onLaunchScenario?.(scenario);
  };

  return (
    <div className={`relative z-20 inline-flex ${containerClassName}`.trim()} ref={containerRef}>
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
        dropdownStyle &&
        createPortal(
          <div
            style={{
              position: 'absolute',
              top: dropdownStyle.top,
              left: dropdownStyle.left,
              zIndex: 9999,
              width: dropdownWidth,
            }}
            className="mt-1 overflow-hidden rounded-xl border border-slate-800 bg-slate-900 shadow-xl"
          >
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
                    {scenario.description || 'Scripted demo'}
                  </div>
                </button>
              ))}
            </div>
          </div>,
          document.body
        )
      ) : null}
    </div>
  );
}
