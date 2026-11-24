import { useId, useRef, type ReactNode } from 'react';
import { HorizontalScrollbar } from './shared/HorizontalScrollbar';

/**
 * Shared dialog navigation: one row of plain text tabs with an underline on the
 * selected tab. Sized for 4–5 tabs; extra tabs scroll sideways by swipe or
 * trackpad, and mouse users get a hover-revealed, draggable scrollbar.
 */
export function DialogTabs({ label, value, onChange, items, children, scrollPanel = false, trailing }: {
  label: string;
  value: string;
  onChange(value: string): void;
  items: { id: string; label: ReactNode; icon?: ReactNode }[];
  children: ReactNode;
  compact?: boolean;
  scrollPanel?: boolean;
  /** A small control at the right end of the tab row (for example a pager), so it costs no extra row. */
  trailing?: ReactNode;
}) {
  const id = useId();
  const tablistRef = useRef<HTMLElement>(null);
  return <div className={`settings-section-shell min-w-0 gap-4 ${scrollPanel ? 'flex min-h-0 flex-1 flex-col' : 'grid'}`}>
    <div className={`aglit-dialog-tabs-wrap${scrollPanel ? ' shrink-0' : ''}`}>
    <nav ref={tablistRef} role="tablist" aria-label={label} className={`aglit-dialog-tabs${scrollPanel ? ' touch-pan-x overflow-y-hidden' : ''}${trailing ? ' pr-32' : ''}`}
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
    <HorizontalScrollbar target={tablistRef} label={`Scroll ${label}`} />
    {trailing && <div className="absolute right-0 top-1/2 -translate-y-1/2">{trailing}</div>}
    </div>
    <section id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-${value}`}
      className={`min-w-0${scrollPanel ? ' min-h-0 flex-1 overflow-y-auto overscroll-y-contain' : ''}`}>{children}</section>
  </div>;
}
