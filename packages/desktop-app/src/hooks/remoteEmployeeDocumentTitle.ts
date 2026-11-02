interface RemoteEmployeeBranding {
  resolvedAgentId?: string;
  resolvedAgentName?: string;
  resolvedAgentShortDescription?: string;
  primaryAssistantAgentId?: string;
  primaryAssistantName?: string;
  primaryAssistantShortDescription?: string;
}

export const resolveRemoteEmployeeDocumentTitle = (
  access: RemoteEmployeeBranding | null | undefined,
  defaultTitle = 'Aglit AI'
): string => {
  const resolvedId = access?.resolvedAgentId?.trim();
  const isPrimaryAssistant = Boolean(
    resolvedId && resolvedId === access?.primaryAssistantAgentId?.trim()
  );
  const employeeName =
    access?.resolvedAgentName?.trim() ||
    (isPrimaryAssistant ? access?.primaryAssistantName?.trim() : undefined);
  const shortDescription =
    access?.resolvedAgentShortDescription?.trim() ||
    (isPrimaryAssistant ? access?.primaryAssistantShortDescription?.trim() : undefined);
  return employeeName && shortDescription
    ? `${employeeName} | ${shortDescription}`
    : employeeName || shortDescription || defaultTitle;
};
