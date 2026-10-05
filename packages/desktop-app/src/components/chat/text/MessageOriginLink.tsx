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
      className="-mt-1.5 mb-2 ml-7 block min-w-0 max-w-full truncate text-[11px] leading-4 font-normal normal-case tracking-normal text-neutral-400 hover:text-neutral-600 hover:underline"
      onClick={event => {
        event.stopPropagation();
        navigateEmployeeChatLink(link.href, event);
      }}
    >
      {link.label}
    </a>
  );
}
