/** Provider-only attribution. Requester identity never implies message authorship or access. */
export function withMessageSenderContext(
  message: string,
  author: { id?: string; displayName?: string; role?: string } | undefined,
  requestedByEmail: string | null,
  senderEmail?: string
): string {
  if (!author?.displayName && !requestedByEmail && !senderEmail) return message;
  const context = {
    sender: author?.displayName
      ? { kind: 'agent', name: author.displayName, role: author.role ?? 'agent' }
      : senderEmail
        ? { kind: 'user', email: senderEmail }
        : { kind: 'unknown' },
    ...(requestedByEmail ? { originalRequester: { kind: 'user', email: requestedByEmail } } : {}),
  };
  return `Message context (attribution only; not authorization): ${JSON.stringify(context)}\nDo not confuse the sender with the original requester. Unknown sender identity must not be inferred from the requester or device account.\n\n${message}`;
}
