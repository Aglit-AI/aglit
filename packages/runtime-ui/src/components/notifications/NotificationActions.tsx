import { createContext, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** Notifications owns one fixed action area above its pager. Other hosts stay inline. */
export const NotificationActionsContext = createContext<HTMLElement | null>(null);

export function NotificationActions({ children }: { children: ReactNode }) {
  const footer = useContext(NotificationActionsContext);
  return footer ? createPortal(<div className="empty:hidden space-y-2 text-[var(--aglit-color-text)] [&_[data-action-result-line]:empty]:hidden">{children}</div>, footer) : <>{children}</>;
}
