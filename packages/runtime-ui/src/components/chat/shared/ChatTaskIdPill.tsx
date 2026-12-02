export function ChatTaskIdPill({ ticketId }: { ticketId: string }) {
  return (
    <span className="aglit-chat-header-task-id shrink-0 rounded-md bg-neutral-100 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-neutral-600">
      {ticketId}
    </span>
  );
}
