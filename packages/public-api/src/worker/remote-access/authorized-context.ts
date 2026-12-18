import type { Context, MiddlewareHandler } from "hono";
import type { RestrictedTeamRole } from '@aglit-ai/types';
import { REMOTE_SESSION_COOKIE_NAMES } from "./auth-session";
import type {
  AuthenticatedUser,
  DeviceRegistration,
  ScopedRemoteDeviceRecord,
} from "./contracts";
import type { AuthenticatedEmployeeRequest } from "./employee-task-delegation-auth";
import type { DeviceAuthResult } from "../third-party-api/device-signature-auth";
import {
  InvalidRemoteRequestScope,
  RetiredWorkspaceVanity,
  resolveRemoteRouteInputs,
  isRemoteRequest,
  type RemoteRouteInputs,
} from "./request-scope";

export type RemotePrincipal =
  | Readonly<{
      kind: "human";
      user: AuthenticatedUser;
      actor: { id: string; email: string };
      mechanism: "session" | "oauth" | "impersonation";
      transport: "cookie" | "session-header" | "bearer";
      csrfValidated: boolean;
      sessionComputerId?: string;
    }>
  | Readonly<{
      kind: "device";
      proof: Extract<DeviceAuthResult, { ok: true }>;
      capability: "realtime-publisher";
      binding: { method: string; pathname: string; bodySha256: string };
    }>
  | Readonly<{ kind: "employee"; proof: AuthenticatedEmployeeRequest }>
  | Readonly<{
      kind: "public";
      capability: "login" | "static" | "health" | "branding" | "preflight";
    }>
  | Readonly<{
      kind: "handler-capability";
      capability: "session-sync" | "notification";
      method: string;
      pathname: string;
    }>;

export type AuthorizedRemoteContext = Readonly<{
  inputs: RemoteRouteInputs;
  principal: RemotePrincipal;
  deviceId: string | null;
  workspaceId: string | null;
  selectedDevice: DeviceRegistration | null;
  selectedRecord: ScopedRemoteDeviceRecord | null;
  visibleDevices: readonly DeviceRegistration[];
  allowedDeviceIds: readonly string[];
  restrictedTeamRole?: RestrictedTeamRole;
  signedProjectStreamDeviceId?: string;
}>;
export type RemoteContextDependencies = {
  authenticate(
    c: Context,
    inputs: RemoteRouteInputs,
  ): Promise<RemotePrincipal | Response>;
  authorize(
    c: Context,
    inputs: RemoteRouteInputs,
    principal: RemotePrincipal,
  ): Promise<Omit<AuthorizedRemoteContext, "inputs" | "principal"> | Response>;
};

const immutable = <T>(value: T): T => {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) immutable(child);
    Object.freeze(value);
  }
  return value;
};
const contexts = new WeakMap<Request, AuthorizedRemoteContext>();
/** How long this boundary's sign-in and device-access checks took, for Server-Timing. */
export const remoteBoundaryTiming = new WeakMap<Request, { authenticateMs: number; authorizeMs: number }>();
export const getAuthorizedRemoteContext = (
  c: Context,
): AuthorizedRemoteContext => {
  const context = contexts.get(c.req.raw);
  if (!context)
    throw new Error("Authorized remote context required before dispatch");
  return context;
};
export const hasAuthorizedRemoteContext = (c: Context): boolean =>
  contexts.has(c.req.raw);
export const remoteHuman = (c: Context): AuthenticatedUser | null => {
  const principal = contexts.get(c.req.raw)?.principal;
  return principal?.kind === "human" ? principal.user : null;
};
export const authorizedRemoteDevice = (
  c: Context,
  deviceId?: string | null,
): DeviceRegistration | null => {
  const context = getAuthorizedRemoteContext(c);
  if (!deviceId) return context.selectedDevice;
  return (
    context.visibleDevices.find((device) => device.deviceId === deviceId) ??
    null
  );
};

/** One idempotent boundary, shared by parent and standalone, bound to the exact Request. */
export const createAuthorizedRemoteMiddleware =
  (dependencies: RemoteContextDependencies): MiddlewareHandler =>
  async (c, next) => {
    if (contexts.has(c.req.raw)) return next();
    // User-global APIs authenticate through the parent public boundary. A stale
    // employee cookie must not turn their requests into device-scope failures.
    if (!isRemoteRequest(c.req.raw)) return next();
    let inputs: RemoteRouteInputs;
    try {
      inputs = resolveRemoteRouteInputs(c.req.raw);
    } catch (error) {
      if (!(error instanceof InvalidRemoteRequestScope)) throw error;
      return error instanceof RetiredWorkspaceVanity
        ? c.json({ error: "workspace_vanity_retired" }, 410)
        : c.json({ error: "invalid_device_scope" }, 400);
    }
    if (!inputs.isRemote) return next();
    if (
      !inputs.isRoot &&
      inputs.pathname !== inputs.rawPathname &&
      ["GET", "HEAD"].includes(c.req.method) &&
      ![
        "x-aglit-request-signature",
        "x-aglit-device-id",
        "x-aglit-signed-path",
      ].some((name) => c.req.raw.headers.has(name))
    ) {
      const canonical = new URL(c.req.url);
      canonical.pathname = inputs.pathname;
      return c.redirect(canonical.toString(), 302);
    }
    const authenticateStartedAt = Date.now();
    const principal = await dependencies.authenticate(c, inputs);
    const authenticatedAt = Date.now();
    if (principal instanceof Response) {
      if (principal.status === 401 && inputs.isDocument) {
        const login = new URL("/", inputs.origin);
        const page = new URL(c.req.url);
        // A Console root rewritten to /chats can return here with the login
        // intent still attached. Never wrap that intent in another return URL.
        const repeatedLogin = page.searchParams.get("login") === "1" &&
          page.searchParams.has("redirectTo");
        if (repeatedLogin) {
          // The private Dev proxy forwards Console under the website host.
          // /login is its dedicated browser entry, even on older gateways.
          if (inputs.rawPathname !== "/chats" ||
              !["dev.aglit.ai", "console.dev.aglit.ai"].includes(login.hostname)) return principal;
          login.pathname = "/login";
        }
        login.searchParams.set("login", "1");
        login.searchParams.set(
          "redirectTo",
          repeatedLogin ? "https://console.dev.aglit.ai/" : inputs.rawPathname + page.search,
        );
        return new Response(null, {
          status: 302,
          headers: {
            location: login.pathname + login.search,
            "referrer-policy": "no-referrer",
            "cache-control": "no-store",
          },
        });
      }
      return principal;
    }
    const authorized = await dependencies.authorize(c, inputs, principal);
    remoteBoundaryTiming.set(c.req.raw, {
      authenticateMs: authenticatedAt - authenticateStartedAt, authorizeMs: Date.now() - authenticatedAt,
    });
    if (authorized instanceof Response) {
      const url = new URL(c.req.url);
      // A stale browser selection cannot strand the account's entry page.
      // Explicit destinations and API requests retain the original denial.
      const recoverableRoot = principal.kind === "human" && principal.transport === "cookie" &&
        inputs.isDocument && ["/", "/remote-access"].includes(inputs.rawPathname) &&
        !inputs.target.explicitDevice && !inputs.claims.workspaceIds.length &&
        !url.searchParams.has("remoteSession") && !c.req.header("x-aglit-remote-session") &&
        (inputs.target.deviceSource === "cookie" || inputs.credentials.remoteSessionToken);
      if (authorized.status === 403 && recoverableRoot) {
        const body: unknown = await authorized.clone().json().catch(() => null);
        if (body && typeof body === "object" && !Array.isArray(body) && Object.keys(body).length === 1 &&
            (body as Record<string, unknown>).error === "device_forbidden") {
          const headers = new Headers({ location: inputs.rawPathname + url.search, "cache-control": "no-store" });
          const secure = url.protocol === "https:" ? " Secure;" : "";
          for (const name of ["aglit_chat_device_id", "aglit_chat_employee_id", ...REMOTE_SESSION_COOKIE_NAMES]) {
            for (const path of REMOTE_SESSION_COOKIE_NAMES.has(name) ? ["/", "/remote-access"] : ["/"])
              headers.append("set-cookie", `${name}=; Path=${path}; HttpOnly;${secure} SameSite=Strict; Max-Age=0`);
          }
          return new Response(null, { status: 302, headers });
        }
      }
      return authorized;
    }
    const context = Object.freeze({
      inputs,
      principal: immutable(structuredClone(principal)),
      ...immutable(structuredClone(authorized)),
    });
    contexts.set(c.req.raw, context);
    return next();
  };
