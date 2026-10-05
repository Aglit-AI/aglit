import { navigateEmployeeChatLink } from '../../employeeChatLinkNavigation';
import { getMessageOriginLink } from './messageOrigin';

export function MessageOriginLink({
  message,
}: {
  message: { metadata?: Record<string, unknown> };
}) {
  const link = getMessageOriginLink(message);
  if (!link) return null;
  return (
    <a
      href={link.href}
      title={link.label}
      data-prevent-assistant-dialog
      className="min-w-0 max-w-full truncate text-[11px] normal-case tracking-normal text-neutral-500 hover:text-neutral-700 hover:underline"
      onClick={event => {
        event.stopPropagation();
        navigateEmployeeChatLink(link.href, event);
      }}
    >
      {link.label}
    </a>
  );
}
