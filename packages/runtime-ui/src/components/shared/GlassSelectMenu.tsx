import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

import { Check, ChevronDown } from 'lucide-react';

export interface GlassSelectOption<T extends string = string> {
  value: T;
  label: string;
  description?: string;
  icon?: ReactNode;
  disabled?: boolean;
}

interface GlassSelectMenuProps<T extends string = string> {
  value?: T | null;
  options: readonly GlassSelectOption<T>[];
  onChange: (value: T) => void;
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
  align?: 'start' | 'end';
  buttonClassName?: string;
  menuClassName?: string;
  renderValue?: (option: GlassSelectOption<T> | undefined) => ReactNode;
}

export function GlassSelectMenu<T extends string = string>({
  value,
  options,
  onChange,
  placeholder,
  disabled = false,
  ariaLabel,
  align = 'start',
  buttonClassName,
  menuClassName,
  renderValue,
}: GlassSelectMenuProps<T>) {
  const [isOpen, setIsOpen] = useState(false);
  const [menuStyle, setMenuStyle] = useState<CSSProperties | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  const selectedOption = useMemo(
    () => options.find(option => option.value === value),
    [options, value]
  );

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (menuRef.current?.contains(target) || buttonRef.current?.contains(target)) {
        return;
      }
      setIsOpen(false);
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [isOpen]);

  const updateMenuPosition = () => {
    const button = buttonRef.current;
    const menu = menuRef.current;
    if (!button || !menu) {
      return;
    }

    const rect = button.getBoundingClientRect();
    const padding = 12;
    const menuWidth = Math.max(rect.width, menu.offsetWidth || rect.width);
    const menuHeight = menu.offsetHeight || 0;

    let top = rect.bottom + 10;
    if (top + menuHeight > window.innerHeight - padding) {
      top = Math.max(padding, rect.top - menuHeight - 10);
    }

    let left = align === 'end' ? rect.right - menuWidth : rect.left;
    left = Math.min(Math.max(padding, left), window.innerWidth - menuWidth - padding);

    setMenuStyle({
      position: 'fixed',
      top,
      left,
      width: menuWidth,
      zIndex: 100220,
    });
  };

  useLayoutEffect(() => {
    if (!isOpen) {
      return;
    }
    updateMenuPosition();
  }, [isOpen, options, value, align]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const handleReposition = () => updateMenuPosition();
    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, true);
    return () => {
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('scroll', handleReposition, true);
    };
  }, [isOpen, options, value, align]);

  const defaultValue = (
    <span className="truncate">{selectedOption?.label ?? placeholder ?? ''}</span>
  );

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={isOpen ? menuId : undefined}
        aria-label={ariaLabel}
        onClick={() => {
          if (disabled) {
            return;
          }
          setIsOpen(open => !open);
        }}
        className={[
          'group inline-flex min-w-0 items-center gap-2 rounded-lg border border-white/18 bg-[linear-gradient(180deg,rgba(2,6,23,0.96),rgba(2,6,23,0.92))] px-3 py-2 text-left text-sm text-slate-100 shadow-[0_18px_42px_-30px_rgba(15,23,42,1),inset_0_1px_0_rgba(255,255,255,0.08)] backdrop-blur-xl transition',
          'hover:border-sky-300/35 hover:bg-[linear-gradient(180deg,rgba(2,6,23,0.98),rgba(2,6,23,0.94))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/35 disabled:cursor-not-allowed disabled:opacity-60',
          buttonClassName ?? '',
        ]
          .filter(Boolean)
          .join(' ')}
      >
        <span className="min-w-0 flex-1">{renderValue?.(selectedOption) ?? defaultValue}</span>
        <ChevronDown
          size={16}
          className={`shrink-0 text-slate-400 transition-transform duration-150 ${
            isOpen ? 'rotate-180 text-sky-200' : 'group-hover:text-slate-200'
          }`}
          aria-hidden="true"
        />
      </button>

      {isOpen && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={menuRef}
              id={menuId}
              role="listbox"
              className={[
                'max-h-[min(24rem,calc(100vh-24px))] overflow-y-auto rounded-xl border border-white/18 bg-[linear-gradient(180deg,rgba(2,6,23,0.985),rgba(2,6,23,0.95))] p-1.5 shadow-[0_26px_90px_-30px_rgba(15,23,42,1),inset_0_1px_0_rgba(255,255,255,0.06)] backdrop-blur-xl',
                menuClassName ?? '',
              ]
                .filter(Boolean)
                .join(' ')}
              style={
                menuStyle
                  ? { ...menuStyle, visibility: 'visible' }
                  : { position: 'fixed', top: 0, left: 0, visibility: 'hidden' }
              }
            >
              {options.map(option => {
                const isSelected = option.value === value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    disabled={option.disabled}
                    onClick={() => {
                      if (option.disabled) {
                        return;
                      }
                      onChange(option.value);
                      setIsOpen(false);
                    }}
                    className={`flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left transition disabled:cursor-not-allowed disabled:opacity-50 ${
                      isSelected
                        ? 'bg-sky-400/18 text-sky-50 shadow-[inset_0_0_0_1px_rgba(125,211,252,0.2)]'
                        : 'text-slate-200 hover:bg-white/[0.08] hover:text-white'
                    }`}
                  >
                    {option.icon ? (
                      <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center">
                        {option.icon}
                      </span>
                    ) : (
                      <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center">
                        {isSelected ? <Check size={14} className="text-sky-200" /> : null}
                      </span>
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{option.label}</span>
                      {option.description ? (
                        <span className="mt-0.5 block text-xs text-slate-400">
                          {option.description}
                        </span>
                      ) : null}
                    </span>
                    {option.icon && isSelected ? (
                      <Check size={14} className="mt-0.5 shrink-0 text-sky-200" />
                    ) : null}
                  </button>
                );
              })}
            </div>,
            document.body
          )
        : null}
    </>
  );
}
