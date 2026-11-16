import { matchManagedDeviceRealtimeAuthRoute } from "./realtime-handlers";
import { extractBearerCredential } from "../bearer-credential";
import {
  isBrowserHostedAppHostname,
  matchRemoteBrowserRoute,
} from "@aglit-ai/types";
import {
  canonicalizeRemoteAccessPath,
  normalizeScopedPrefix,
} from "./shell-path-rewrite";
import { isVoiceWebSocketPath, readVoiceWebSocketProtocol } from './voice-websocket-protocol';

export class InvalidRemoteRequestScope extends Error {}
export class RetiredWorkspaceVanity extends InvalidRemoteRequestScope {}
export const REMOTE_PIPELINE_DEVICE_CATALOG_PATH = "/users/me/remote-pipeline-devices";
export type RemoteRequestScope = {
  deviceIds: readonly string[];
  workspaceIds: readonly string[];
};
export type RemoteRouteInputs = Readonly<{
  canonicalUrl: string;
  origin: string;
  rawPathname: string;
  pathname: string;
  hostname: string;
  isRemote: boolean;
  isRoot: boolean;
  isPage: boolean;
  isDocument: boolean;
  isExplicitLogin: boolean;
  isAuth: boolean;
  isStatic: boolean;
  publicCapability:
    | "preflight"
    | "health"
    | "session-sync"
    | "branding"
    | "notification"
    | null;
  publicLogin: boolean;
  hasUserCredentials: boolean;
  target: Readonly<{
    deviceId: string | null;
    workspaceId: string | null;
    employeeId: string | null;
    sessionId: string | null;
    deviceSource: "query" | "agent" | "cookie" | null;
    explicitDevice: boolean;
  }>;
  credentials: Readonly<{
    cookies: Readonly<Record<string, string>>;
    remoteSessionToken: string | null;
    bearer: string | null;
    publicSession: string | null;
    csrf: string;
    origin: string | null;
    isWebSocket: boolean;
  }>;
  claims: RemoteRequestScope;
}>;

export const parseRemoteCookies = (
  header: string | null,
): Readonly<Record<string, string>> => {
  const cookies: Record<string, string> = {};
  for (const pair of header?.split(";") ?? []) {
    const separator = pair.indexOf("=");
    if (separator <= 0) continue;
    const name = pair.slice(0, separator).trim();
    if (Object.hasOwn(cookies, name)) continue;
    try {
      cookies[name] = decodeURIComponent(pair.slice(separator + 1).trim());
    } catch {
      cookies[name] = pair.slice(separator + 1).trim();
    }
  }
  return Object.freeze(cookies);
};

const id = (value: string): string => {
  const normalized = value.trim();
  if (
    !normalized ||
    normalized.length > 256 ||
    /[\\/\x00-\x20,]/.test(normalized)
  )
    throw new InvalidRemoteRequestScope();
  return normalized;
};

/** Classify the route before reading device claims or ambient remote cookies. */
export const isRemoteRequest = (request: Request): boolean => {
  const url = new URL(request.url);
  if (url.hostname.toLowerCase() === 'pipelines.aglit.ai' &&
      url.pathname !== REMOTE_PIPELINE_DEVICE_CATALOG_PATH &&
      url.pathname !== '/auth/session/sync' &&
      !/^\/remote-access\/api\/(?:pipelines(?:\/|$)|auth$|session\/sync$)/.test(url.pathname)) return false;
  const safe = request.method === "GET" || request.method === "HEAD";
  return url.pathname === REMOTE_PIPELINE_DEVICE_CATALOG_PATH ||
    url.pathname === '/auth/session/sync' ||
    url.pathname === "/" ||
    /^\/(?:remote-access|devices|employees|workspaces)(?:\/|$)/.test(url.pathname) ||
    (safe && [
      "/api/workspace-branding/logo",
      "/workspace-branding/logo",
    ].includes(url.pathname));
};

/** Every route/scope input is parsed here. Handlers never choose a second target. */
export const resolveRemoteRouteInputs = (
  request: Request,
): RemoteRouteInputs => {
  if (request.headers.has("x-aglit-vanity-subdomain"))
    throw new RetiredWorkspaceVanity();
  const url = new URL(request.url),
    rawPathname = url.pathname;
  const hostname = url.hostname.toLowerCase(),
    method = request.method.toUpperCase();
  const isRoot = rawPathname === "/" && isBrowserHostedAppHostname(hostname);
  const pathname = isRoot
    ? "/remote-access"
    : canonicalizeRemoteAccessPath(rawPathname);
  let voiceSessionToken: string | null = null;
  if (request.headers.get('upgrade')?.toLowerCase() === 'websocket' &&
      isVoiceWebSocketPath(pathname)) {
    if (['remoteSession', 'session', 'token', 'email'].some(name => url.searchParams.has(name)))
      throw new InvalidRemoteRequestScope();
    try {
      voiceSessionToken = readVoiceWebSocketProtocol(
        request.headers.get('sec-websocket-protocol')
      ).sessionToken;
    } catch {
      throw new InvalidRemoteRequestScope();
    }
    if (voiceSessionToken && request.headers.get('x-aglit-remote-session')?.trim() &&
        request.headers.get('x-aglit-remote-session')?.trim() !== voiceSessionToken)
      throw new InvalidRemoteRequestScope();
  }
  const realtime = matchManagedDeviceRealtimeAuthRoute(method, pathname);
  const match = matchRemoteBrowserRoute(pathname);
  const params = match?.params as
    | { deviceId?: string; employeeId?: string; workspaceId?: string; sessionId?: string }
    | undefined;
  const safe = method === "GET" || method === "HEAD";
  const isPage =
    safe &&
    (pathname === "/remote-access" ||
      pathname === "/devices" ||
      Boolean(match));
  const isExplicitLogin = isRoot && url.searchParams.get("login") === "1";
  const cookies = parseRemoteCookies(request.headers.get("cookie"));
  const devices = new Set<string>(),
    workspaces = new Set<string>();
  const add = (set: Set<string>, value: string) => set.add(id(value));
  const query = (names: string[], set: Set<string>): string | null => {
    let first: string | null = null;
    for (const name of names)
      for (const value of url.searchParams.getAll(name)) {
        add(set, value);
        first ??= id(value);
      }
    return first;
  };
  const employeePage = safe && Boolean(params?.employeeId);
  // The optional device on an employee page is a viewer selection. Resolve
  // the actual runtime from the authenticated employee directory in the app.
  const queryDevice = employeePage ? null : query(["deviceId", "device_id"], devices);
  if (url.searchParams.has('workspaceId') || url.searchParams.has('workspace_id'))
    throw new InvalidRemoteRequestScope();
  let pathDevice: string | null = null,
    pathWorkspace: string | null = null,
    pathAgent: string | null = null;
  const segments = rawPathname.split("/").map((value) => {
    try {
      return decodeURIComponent(value);
    } catch {
      throw new InvalidRemoteRequestScope();
    }
  });
  for (let index = 0; index < segments.length - 1; index++) {
    const value = segments[index + 1];
    if (!value) continue;
    if (
      segments[index] === "devices" && !["assets", "icons"].includes(value)
    ) {
      add(devices, value);
      pathDevice ??= id(value);
    }
    if (segments[index] === "workspaces") {
      add(workspaces, value);
      pathWorkspace ??= id(value);
    }
    if (segments[index] === "agents") pathAgent ??= value;
  }
  const agents = [
    ...url.searchParams.getAll("employeeId"),
    ...url.searchParams.getAll("agent"),
    ...(pathAgent ? [pathAgent] : []),
  ];
  let compositeDevice: string | null = null;
  for (const agent of agents) {
    const separator = agent.lastIndexOf("@");
    if (separator >= 0) {
      add(devices, agent.slice(separator + 1));
      compositeDevice ??= id(agent.slice(separator + 1));
    }
  }
  const headerDevice = request.headers.get("x-aglit-resolved-device-id");
  const headerWorkspace = request.headers.get("x-aglit-resolved-workspace-id");
  if (headerDevice !== null) add(devices, headerDevice);
  if (headerWorkspace !== null) add(workspaces, headerWorkspace);
  const explicitDevice =
    queryDevice ||
    pathDevice ||
    compositeDevice ||
    headerDevice?.trim() ||
    null;
  const cookieDevice =
    !explicitDevice && !isExplicitLogin && !employeePage &&
      pathname !== "/remote-access/api/pipelines" &&
      pathname !== REMOTE_PIPELINE_DEVICE_CATALOG_PATH
      ? cookies["aglit_chat_device_id"]?.trim() || null
      : null;
  if (cookieDevice) add(devices, cookieDevice);
  if (devices.size + workspaces.size > 16)
    throw new InvalidRemoteRequestScope();
  const publicSession =
    request.headers.get("x-aglit-public-chat-session")?.trim() || null;
  const bearer = extractBearerCredential(request.headers);
  const isStatic =
    safe &&
    /^(?:\/remote-access|\/devices)\/(?:assets|icons)(?:\/|$)/.test(pathname);
  let publicCapability: RemoteRouteInputs["publicCapability"] = null;
  if (method === "OPTIONS") publicCapability = "preflight";
  else if (safe && rawPathname === "/health") publicCapability = "health";
  else if (
    method === "POST" &&
    pathname === "/auth/session/sync"
  )
    publicCapability = "session-sync";
  else if (
    safe &&
    [
      "/api/workspace-branding/logo",
      "/workspace-branding/logo",
    ].includes(pathname)
  )
    publicCapability = "branding";
  else if (
    (method === "POST" &&
      pathname === "/remote-access/api/notification-actions") ||
    (safe &&
      /^\/remote-access\/api\/notification-assets\/[^/]+$/.test(pathname))
  )
    publicCapability = "notification";
  const hasUserCredentials = Boolean(
    bearer ||
    publicSession ||
    Object.hasOwn(cookies, "aglit_session_id") ||
    Object.hasOwn(cookies, "aglit_spoof_token"),
  );
  const publicLogin =
    isPage &&
    (employeePage || isExplicitLogin ||
      ((rawPathname === "/" || rawPathname === "/remote-access") &&
        !devices.size &&
        !workspaces.size));
  const isRemote = isRemoteRequest(request);
  url.pathname = pathname;
  return Object.freeze({
    canonicalUrl: url.toString(),
    origin: url.origin,
    rawPathname,
    pathname: normalizeScopedPrefix(pathname),
    hostname,
    isRemote,
    isRoot,
    isPage,
    isDocument:
      isPage &&
      (request.headers.get("sec-fetch-dest") === "document" ||
        request.headers.get("accept")?.includes("text/html") === true),
    isExplicitLogin,
    isAuth: pathname === "/remote-access/api/auth",
    isStatic,
    publicCapability,
    publicLogin,
    hasUserCredentials,
    target: Object.freeze({
      deviceId: explicitDevice || cookieDevice,
      workspaceId:
        params?.workspaceId ||
        pathWorkspace ||
        headerWorkspace?.trim() ||
        null,
      employeeId: params?.employeeId || realtime?.employeeId || agents[0]?.trim() || null,
      sessionId:
        realtime?.sessionId ||
        params?.sessionId ||
        url.searchParams.get("sessionId")?.trim() ||
        null,
      deviceSource:
        queryDevice || pathDevice
          ? "query"
          : compositeDevice
            ? "agent"
            : cookieDevice
              ? "cookie"
              : null,
      explicitDevice: Boolean(explicitDevice),
    }),
    credentials: Object.freeze({
      cookies,
      bearer,
      publicSession,
      csrf: request.headers.get("x-aglit-csrf") || "",
      origin: request.headers.get("origin"),
      isWebSocket:
        request.headers.get("upgrade")?.toLowerCase() === "websocket",
      remoteSessionToken:
        voiceSessionToken ||
        request.headers.get("x-aglit-remote-session")?.trim() ||
        cookies["aglit_remote_session"] ||
        cookies["aglit_remote_session_token"] ||
        null,
    }),
    claims: Object.freeze({
      deviceIds: Object.freeze([...devices]),
      workspaceIds: Object.freeze([...workspaces]),
    }),
  });
};

export const collectRemoteRequestScope = (
  request: Request,
): RemoteRequestScope => resolveRemoteRouteInputs(request).claims;
