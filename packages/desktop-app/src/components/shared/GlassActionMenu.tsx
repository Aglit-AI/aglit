import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

import { ChevronDown } from 'lucide-react';

export interface GlassActionMenuItem {
  id: string;
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  disabled?: boolean;
  tone?: 'default' | 'danger';
}

interface GlassActionMenuProps {
  trigger: ReactNode;
  items: readonly GlassActionMenuItem[];
  disabled?: boolean;
  align?: 'start' | 'end';
  triggerClassName?: string;
  menuClassName?: string;
  ariaLabel?: string;
  showChevron?: boolean;
}

export function GlassActionMenu({
  trigger,
  items,
  disabled = false,
  align = 'end',
  triggerClassName,
  menuClassName,
  ariaLabel,
  showChevron = false,
}: GlassActionMenuProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [menuStyle, setMenuStyle] = useState<CSSProperties | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (menuRef.current?.contains(target) || triggerRef.current?.contains(target)) {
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
    const triggerElement = triggerRef.current;
    const menuElement = menuRef.current;
    if (!triggerElement || !menuElement) {
      return;
    }

    const rect = triggerElement.getBoundingClientRect();
    const padding = 12;
    const menuWidth = Math.max(rect.width, menuElement.offsetWidth || rect.width);
    const menuHeight = menuElement.offsetHeight || 0;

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
  }, [isOpen, align, items.length]);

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
  }, [isOpen, align, items.length]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-controls={isOpen ? menuId : undefined}
        aria-label={ariaLabel}
        onClick={() => {
          if (disabled) {
            return;
          }
          setIsOpen(open => !open);
        }}
        className={triggerClassName}
      >
        <span className="flex items-center gap-1.5">
          {trigger}
          {showChevron ? (
            <ChevronDown
              size={14}
              className={`transition-transform ${isOpen ? 'rotate-180' : ''}`}
              aria-hidden="true"
            />
          ) : null}
        </span>
      </button>

      {isOpen && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={menuRef}
              id={menuId}
              role="menu"
              className={[
                'overflow-hidden rounded-xl border border-white/12 bg-slate-950/97 p-1.5 shadow-[0_28px_90px_-38px_rgba(15,23,42,1)] backdrop-blur-xl',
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
              {items.map(item => (
                <button
                  key={item.id}
                  type="button"
                  role="menuitem"
                  disabled={item.disabled}
                  onClick={() => {
                    if (item.disabled) {
                      return;
                    }
                    setIsOpen(false);
                    item.onSelect();
                  }}
                  className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition disabled:cursor-not-allowed disabled:opacity-50 ${
                    item.tone === 'danger'
                      ? 'text-rose-200 hover:bg-rose-500/14 hover:text-rose-100'
                      : 'text-slate-200 hover:bg-white/[0.08] hover:text-white'
                  }`}
                >
                  <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                    {item.icon}
                  </span>
                  <span className="truncate">{item.label}</span>
                </button>
              ))}
            </div>,
            document.body
          )
        : null}
    </>
  );
}
