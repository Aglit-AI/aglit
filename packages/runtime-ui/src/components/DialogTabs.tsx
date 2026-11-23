import { useId, type ReactNode } from 'react';

/**
 * Shared dialog navigation: one row of plain text tabs with an underline on the
 * selected tab. Sized for 4–5 tabs; extra tabs scroll sideways.
 */
export function DialogTabs({ label, value, onChange, items, children }: {
  label: string;
  value: string;
  onChange(value: string): void;
  items: { id: string; label: ReactNode; icon?: ReactNode }[];
  children: ReactNode;
  compact?: boolean;
}) {
  const id = useId();
  return <div className="settings-section-shell grid min-w-0 gap-4">
    <nav role="tablist" aria-label={label} className="aglit-dialog-tabs"
      onKeyDown={event => {
        const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        const current = tabs.findIndex(tab => tab === event.target);
        if (current < 0) return;
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
          : event.key === 'ArrowRight' ? (current + 1) % tabs.length
          : event.key === 'ArrowLeft' ? (current + tabs.length - 1) % tabs.length : -1;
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
        className="aglit-dialog-tab">
        {item.label}
      </button>)}
    </nav>
    <section id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-${value}`} className="min-w-0">{children}</section>
  </div>;
}
