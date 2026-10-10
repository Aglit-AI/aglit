/** Read only persisted session provenance; tool arguments never supply the requester. */
export function employeeTaskSessionRequester(
  config:
    | {
        remoteAuth?: { userEmail?: unknown };
        requestedByEmail?: unknown;
      }
    | null
    | undefined
): string | undefined {
  const requester = config?.remoteAuth?.userEmail ?? config?.requestedByEmail;
  return typeof requester === 'string' ? requester.trim().toLowerCase() || undefined : undefined;
}
