import type { Context, MiddlewareHandler } from "hono";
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
  remoteSessionDeviceId: string | null;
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
    const principal = await dependencies.authenticate(c, inputs);
    if (principal instanceof Response) {
      if (principal.status === 401 && inputs.isDocument) {
        const login = new URL("/", inputs.origin);
        login.searchParams.set("login", "1");
        login.searchParams.set(
          "redirectTo",
          inputs.rawPathname + new URL(c.req.url).search,
        );
        return new Response(null, {
          status: 302,
          headers: {
            location: login.pathname + login.search,
            "cache-control": "no-store",
          },
        });
      }
      return principal;
    }
    const authorized = await dependencies.authorize(c, inputs, principal);
    if (authorized instanceof Response) return authorized;
    const context = Object.freeze({
      inputs,
      principal: immutable(structuredClone(principal)),
      ...immutable(structuredClone(authorized)),
    });
    contexts.set(c.req.raw, context);
    return next();
  };
