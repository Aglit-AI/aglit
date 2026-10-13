/** Scope hints are routing inputs. No path, query, cookie or forwarded header proves access. */
export type RemoteRequestScope = {
  deviceIds: string[];
  workspaceIds: string[];
  vanitySubdomains: string[];
};

export class InvalidRemoteRequestScope extends Error {}

const scopeId = (value: string): string => {
  const normalized = value.trim();
  if (
    !normalized ||
    normalized.length > 256 ||
    /[\\/\x00-\x20,]/.test(normalized)
  ) {
    throw new InvalidRemoteRequestScope("Invalid remote scope");
  }
  return normalized;
};

export const collectRemoteRequestScope = (
  request: Request,
): RemoteRequestScope => {
  const url = new URL(request.url);
  const deviceIds = new Set<string>();
  const workspaceIds = new Set<string>();
  const vanitySubdomains = new Set<string>();
  const add = (values: Set<string>, value: string) =>
    values.add(scopeId(value));
  for (const name of ["deviceId", "device_id"]) {
    for (const value of url.searchParams.getAll(name)) add(deviceIds, value);
  }
  for (const name of ["workspaceId", "workspace_id"]) {
    for (const value of url.searchParams.getAll(name)) add(workspaceIds, value);
  }
  const segments = url.pathname.split("/").map((value) => {
    try {
      return decodeURIComponent(value);
    } catch {
      throw new InvalidRemoteRequestScope();
    }
  });
  for (let index = 0; index < segments.length - 1; index++) {
    const value = segments[index + 1];
    if (segments[index] === "devices" && value) add(deviceIds, value);
    if (segments[index] === "workspaces" && value) add(workspaceIds, value);
    if (
      segments[index] === "employees" &&
      value &&
      !["assets", "icons"].includes(value)
    ) {
      add(deviceIds, value);
    }
  }
  const agentIds = [
    ...url.searchParams.getAll("agentId"),
    ...url.searchParams.getAll("agent"),
  ];
  for (let index = 0; index < segments.length - 1; index++) {
    if (segments[index] === "agents") agentIds.push(segments[index + 1]);
  }
  for (const agentId of agentIds) {
    const separator = agentId.lastIndexOf("@");
    if (separator >= 0) add(deviceIds, agentId.slice(separator + 1));
  }
  for (const [name, values] of [
    ["x-aglit-resolved-device-id", deviceIds],
    ["x-aglit-resolved-workspace-id", workspaceIds],
    ["x-aglit-vanity-subdomain", vanitySubdomains],
  ] as const) {
    const value = request.headers.get(name);
    if (value !== null) add(values, value);
  }
  // Additional aliases/path scopes above still require authorization, but only
  // the inputs selected by handleChatRequest suppress its sticky device cookie.
  const routedAgentId = url.searchParams.get("agentId")?.trim() || "";
  const routedAgentSeparator = routedAgentId.lastIndexOf("@");
  const employeePage = /^\/employees\/([^/]+)/.exec(url.pathname);
  const routedEmployee =
    employeePage && !["assets", "icons"].includes(employeePage[1]);
  const hasRoutingDevice = Boolean(
    url.searchParams.get("deviceId")?.trim() ||
    routedEmployee ||
    (routedAgentSeparator >= 0 &&
      routedAgentSeparator < routedAgentId.length - 1) ||
    request.headers.get("x-aglit-resolved-device-id")?.trim(),
  );
  if (
    !(url.pathname === "/" && url.searchParams.get("login") === "1") &&
    !hasRoutingDevice &&
    (url.pathname === "/" ||
      /^\/(?:remote-access|employees|workspaces)(?:\/|$)/.test(url.pathname))
  ) {
    const cookie = request.headers
      .get("cookie")
      ?.split(";")
      .map((value) => value.trim())
      .find((value) => {
        const separator = value.indexOf("=");
        return (
          separator > 0 &&
          value.slice(0, separator).trim() === "aglit_chat_device_id"
        );
      });
    if (cookie) {
      try {
        add(
          deviceIds,
          decodeURIComponent(cookie.slice(cookie.indexOf("=") + 1)),
        );
      } catch {
        throw new InvalidRemoteRequestScope();
      }
    }
  }
  if (deviceIds.size + workspaceIds.size + vanitySubdomains.size > 16) {
    throw new InvalidRemoteRequestScope();
  }
  return {
    deviceIds: [...deviceIds],
    workspaceIds: [...workspaceIds],
    vanitySubdomains: [...vanitySubdomains],
  };
};

/** Authorize every supplied scope, including lower-precedence/conflicting hints. */
export const authorizeCollectedRemoteRequestScope = async (
  scope: RemoteRequestScope,
  authorizeDevice: (deviceId: string) => Promise<boolean>,
  authorizeWorkspace: (
    workspaceId: string,
    deviceIds: string[],
  ) => Promise<boolean>,
): Promise<boolean> => {
  for (const deviceId of scope.deviceIds)
    if (!(await authorizeDevice(deviceId))) return false;
  for (const workspaceId of scope.workspaceIds) {
    if (!(await authorizeWorkspace(workspaceId, scope.deviceIds))) return false;
  }
  return true;
};
