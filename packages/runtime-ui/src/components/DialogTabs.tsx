import { useId, useRef, type ReactNode } from 'react';
import { HorizontalScrollbar } from './shared/HorizontalScrollbar';

/**
 * Shared dialog navigation: one segmented tab track at every width (the default
 * for dialogs). When the tabs outgrow the dialog, the track scrolls sideways and
 * the selected tab is kept in view.
 */
export function DialogTabs({ label, value, onChange, items, children, compact = false }: {
  label: string;
  value: string;
  onChange(value: string): void;
  items: { id: string; label: ReactNode; icon: ReactNode }[];
  children: ReactNode;
  compact?: boolean;
}) {
  const id = useId();
  const tabsRef = useRef<HTMLElement>(null);
  return <div className="settings-section-shell grid min-w-0 gap-4">
    <div className="min-w-0">
    <nav ref={tabsRef} role="tablist" aria-label={label}
      className="aglit-segmented"
      data-compact={compact ? 'true' : undefined}
      onKeyDown={event => {
        const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        const current = tabs.findIndex(tab => tab === event.target);
        if (current < 0) return;
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
          : ['ArrowRight', 'ArrowDown'].includes(event.key) ? (current + 1) % tabs.length
          : ['ArrowLeft', 'ArrowUp'].includes(event.key) ? (current + tabs.length - 1) % tabs.length : -1;
        if (next < 0) return;
        event.preventDefault();
        tabs[next].focus();
        tabs[next].click();
      }}>
      {items.map(item => <button key={item.id} type="button" role="tab"
        id={`${id}-${item.id}`} aria-selected={value === item.id} aria-controls={`${id}-panel`}
        tabIndex={value === item.id ? 0 : -1} onClick={event => {
          event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          onChange(item.id);
        }}
        className="aglit-segmented-item">
        {item.icon}<span>{item.label}</span>
      </button>)}
    </nav>
    <HorizontalScrollbar target={tabsRef} label={`Scroll ${label} tabs`} />
    </div>
    <section id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-${value}`} className="min-w-0">{children}</section>
  </div>;
}
