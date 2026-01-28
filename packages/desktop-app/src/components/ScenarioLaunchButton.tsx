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
  enableDropdown = false, // Temporarily disabled
}: ScenarioLaunchButtonProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const dropdownRef = useRef<HTMLDivElement | null>(null);
  const [dropdownStyle, setDropdownStyle] = useState<{
    top: number;
    left: number;
    maxHeight: number;
  } | null>(null);
  const visibleScenarios = scenarios.filter(
    scenario => (scenario as any).isVisibleInDropdown === true
  );
  const hasScenarios = enableDropdown && visibleScenarios.length > 0;
  const dropdownWidth = 272; // slightly wider to reduce clipping
  const dropdownRowHeight = 60; // Row height used for maxHeight calculation

  useEffect(() => {
    if (!open) return;
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (containerRef.current?.contains(target)) return;
      if (dropdownRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [open]);

  const updateDropdownPosition = () => {
    if (!containerRef.current || visibleScenarios.length === 0) return;
    const rect = containerRef.current.getBoundingClientRect();
    const desiredHeight = visibleScenarios.length * dropdownRowHeight + 12;
    const viewportCap = Math.min(window.innerHeight - 24, 480);
    const maxHeight = Math.max(Math.min(desiredHeight, viewportCap), 320);
    const spaceBelow = window.innerHeight - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const fitBelow = Math.min(desiredHeight, spaceBelow);
    const renderBelow = fitBelow >= dropdownRowHeight || spaceBelow >= spaceAbove;
    const constrainedHeight = renderBelow
      ? Math.max(Math.min(maxHeight, spaceBelow), dropdownRowHeight)
      : Math.max(Math.min(maxHeight, spaceAbove), dropdownRowHeight);
    const top = renderBelow
      ? rect.bottom + 6
      : Math.max(8, rect.top - maxHeight - 6);

    const left = Math.max(
      8,
      Math.min(rect.right - dropdownWidth, window.innerWidth - dropdownWidth - 8)
    );
    setDropdownStyle({ top, left, maxHeight: constrainedHeight });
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
  }, [open, visibleScenarios.length]);

  const handleScenarioSelect = async (scenario: AgentScenario) => {
    setOpen(false);
    await onLaunchScenario?.(scenario);
  };

  return (
    <div className={`relative z-30 inline-flex ${containerClassName}`.trim()} ref={containerRef}>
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

      {open && hasScenarios && dropdownStyle
        ? createPortal(
            <div
              ref={dropdownRef}
              style={{
                position: 'fixed',
                top: dropdownStyle.top,
                left: dropdownStyle.left,
                zIndex: 9999,
                width: dropdownWidth,
                maxHeight: dropdownStyle.maxHeight,
              }}
              className="mt-1 overflow-hidden rounded-xl border border-slate-800 bg-slate-900 shadow-xl"
            >
              <div
                className="max-h-full overflow-y-auto divide-y divide-slate-800"
                role="list"
                aria-label={`${label} scenarios`}
              >
                {visibleScenarios.map(scenario => (
                  <button
                    key={scenario.id}
                    type="button"
                    onClick={() => void handleScenarioSelect(scenario)}
                    className="w-full px-3 py-2 text-left text-sm text-slate-100 transition hover:bg-slate-800"
                    role="listitem"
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
        : null}
    </div>
  );
}
