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
      className="block min-w-0 max-w-full truncate text-[11px] leading-3 font-normal normal-case tracking-normal text-neutral-500 underline underline-offset-2 hover:text-neutral-700"
      onClick={event => {
        event.stopPropagation();
        navigateEmployeeChatLink(link.href, event);
      }}
    >
      {link.label}
    </a>
  );
}
