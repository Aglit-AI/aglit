interface RemoteEmployeeBranding {
  resolvedEmployeeId?: string;
  resolvedAgentName?: string;
  resolvedAgentShortDescription?: string;
  primaryAssistantEmployeeId?: string;
  primaryAssistantName?: string;
  primaryAssistantShortDescription?: string;
}

export const resolveRemoteEmployeeDocumentTitle = (
  access: RemoteEmployeeBranding | null | undefined,
  defaultTitle = 'Aglit AI'
): string => {
  const resolvedId = access?.resolvedEmployeeId?.trim();
  const isPrimaryAssistant = Boolean(
    resolvedId && resolvedId === access?.primaryAssistantEmployeeId?.trim()
  );
  const employeeName =
    access?.resolvedAgentName?.trim() ||
    access?.primaryAssistantName?.trim();
  const shortDescription =
    access?.resolvedAgentShortDescription?.trim() ||
    (isPrimaryAssistant ? access?.primaryAssistantShortDescription?.trim() : undefined);
  return employeeName && shortDescription
    ? `${employeeName} | ${shortDescription}`
    : employeeName || shortDescription || defaultTitle;
};
