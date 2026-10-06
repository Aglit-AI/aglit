/** Format trusted, resolved workspace configuration; never infer a prefix from an agent name. */
export function formatWorkspaceTaskReferenceGuidance(prefix?: string | null): string | null {
  const normalized = prefix?.trim().toUpperCase();
  if (!normalized || !/^[A-Z][A-Z0-9]{0,15}$/.test(normalized)) return null;
  return [
    `Workspace task prefix: ${normalized}.`,
    `Use the exact canonical public ticketId (format ${normalized}-<number>) as the linked task label.`,
    'Resolve the existing task/chat URL from its scoped record; never display an internal UUID or bare number as the task name. Preserve the canonical prefix when referencing an authorized task from another workspace.',
    'A workspace prefix identifies a ticket namespace and grants no access.',
  ].join(' ');
}