import { useId, useRef, type ReactNode } from 'react';
import { HorizontalScrollbar } from './shared/HorizontalScrollbar';

/** Shared account-dialog navigation: sidebar on desktop, tabs on narrow screens. */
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
  return <div className={`settings-section-shell grid gap-4 ${compact ? '' : 'sm:min-h-[430px] sm:grid-cols-[170px_minmax(0,1fr)]'}`}>
    <div className="min-w-0">
    <nav ref={tabsRef} role="tablist" aria-label={label}
      className={`flex gap-1 overflow-x-auto border-b border-neutral-200 pb-2 ${compact ? '' : 'sm:flex-col sm:border-b-0 sm:border-r sm:pr-3'}`}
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
        className={`flex min-h-10 shrink-0 items-center rounded-lg py-2 text-left text-xs font-semibold ${compact ? 'gap-1.5 px-2' : 'gap-2 px-3'} ${
          value === item.id ? 'bg-neutral-950 text-white' : 'text-neutral-600 hover:bg-neutral-100'
        }`}>
        {item.icon}<span className={compact ? 'whitespace-nowrap' : 'whitespace-nowrap sm:whitespace-normal'}>{item.label}</span>
      </button>)}
    </nav>
    <div className={compact ? undefined : "sm:hidden"}><HorizontalScrollbar target={tabsRef} label={`Scroll ${label} tabs`} /></div>
    </div>
    <section id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-${value}`} className="min-w-0">{children}</section>
  </div>;
}
