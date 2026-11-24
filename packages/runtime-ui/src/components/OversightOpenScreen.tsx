import { buildEmployeeChatPath } from '@aglit-ai/types';
import { Monitor } from 'lucide-react';
import { navigateWithinApp } from '../utils/appNavigation';
import { secondaryApprovalActionClass } from './approvalActionStyles';

/** The original chat with its device stream opened full screen, so a person can take over. */
export function buildChatScreenPath({ deviceId, employeeId, sessionId }: { deviceId: string; employeeId: string; sessionId: string }) {
  const path = buildEmployeeChatPath(employeeId, { deviceId, sessionId });
  const url = new URL(path, 'https://aglit.invalid');
  url.searchParams.set('desktopFullscreen', '1');
  return `${url.pathname}${url.search}`;
}

export function OversightOpenScreen({ row, onOpen, label = 'Open screen', className = '' }: {
  row: { deviceId: string; employeeId: string; sessionId: string };
  onOpen?: () => void;
  label?: string;
  className?: string;
}) {
  const href = buildChatScreenPath(row);
  return <a href={href} data-managed-chat-link title="Open the employee's computer to click or type yourself"
    className={`inline-flex items-center justify-center gap-1.5 ${secondaryApprovalActionClass} ${className}`}
    onClick={event => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      event.preventDefault();
      onOpen?.();
      if (!navigateWithinApp(href)) window.location.assign(href);
    }}>
    <Monitor size={13} aria-hidden="true" /> {label}
  </a>;
}
