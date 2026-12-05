import type { Context } from "hono";
import { createHash } from "node:crypto";
import { verifyThirdPartyDeviceRequest } from "../third-party-api/device-signature-auth";
import { authenticateEmployeeRequest } from "./employee-task-delegation-auth";
import { matchManagedDeviceRealtimeAuthRoute } from "./realtime-handlers";
import type { RemoteRouteInputs } from "./request-scope";
import type { RemotePrincipal } from "./authorized-context";
import type { AuthenticatedUser } from "./contracts";
import type { SessionPrincipal } from "../../services/authorization-service";

/** Machine credentials are terminal and retain the exact capability they verified. */
export const authenticateRemotePublisher = async (
  c: Context,
): Promise<RemotePrincipal | Response | null> => {
  const request = c.req.raw;
  const employee = await authenticateEmployeeRequest(request, c.env);
  if (employee instanceof Response) return employee;
  if (employee) {
    c.set("employeeDelegation", employee);
    return { kind: "employee", proof: employee };
  }
  // Viewer v2 proofs share timestamp/signature headers with device proofs.
  // Only device-specific markers select machine authentication; a viewer must
  // still pass ordinary account and endpoint-channel authentication below.
  const machine =
    [
      "x-aglit-device-id",
      "x-aglit-signed-path",
      "x-aglit-body-sha256",
      "x-aglit-signature-version",
      "x-aglit-signature-algorithm",
      "x-aglit-employee-file-manifest",
    ].some((name) => request.headers.has(name));
  if (!machine) return null;
  const pathname = new URL(request.url).pathname;
  const scope = matchManagedDeviceRealtimeAuthRoute(request.method, pathname);
  if (!scope)
    return Response.json(
      { error: "device_capability_forbidden" },
      { status: 403 },
    );
  const rawBody = ["GET", "HEAD", "OPTIONS"].includes(request.method)
    ? ""
    : await request.clone().text();
  const proof = await verifyThirdPartyDeviceRequest({
    request,
    bodySha256: createHash("sha256").update(rawBody).digest("hex"),
    expectedPath: pathname,
    env: c.env,
  });
  if (!proof.ok)
    return Response.json({ error: proof.code }, { status: proof.status });
  if (proof.deviceId !== scope.deviceId)
    return Response.json(
      { error: "device_signature_mismatch" },
      { status: 403 },
    );
  c.set("managedDeviceAuth", proof);
  c.set("managedDeviceRawBody", rawBody);
  return {
    kind: "device",
    proof,
    capability: "realtime-publisher",
    binding: {
      method: request.method,
      pathname,
      bodySha256: createHash("sha256").update(rawBody).digest("hex"),
    },
  };
};

export const authenticateRemotePrincipal = async (
  c: Context,
  inputs: RemoteRouteInputs,
): Promise<RemotePrincipal | Response> => {
  const machine = await authenticateRemotePublisher(c);
  if (machine) return machine;
  if (
    inputs.publicCapability === "session-sync" ||
    inputs.publicCapability === "notification"
  )
    return {
      kind: "handler-capability",
      capability: inputs.publicCapability,
      method: c.req.method,
      pathname: inputs.pathname,
    };
  if (inputs.publicCapability)
    return { kind: "public", capability: inputs.publicCapability };
  if (inputs.isStatic) return { kind: "public", capability: "static" };
  if (
    inputs.isExplicitLogin ||
    (inputs.publicLogin && !inputs.hasUserCredentials)
  )
    return { kind: "public", capability: "login" };
  // Cached attribution is not proof of human authentication. This boundary owns
  // verification, and a successful Request context is the only reusable cache.
  if (c.get("authenticatedUser") || c.get("authContext"))
    return Response.json(
      { error: "unverified_remote_principal" },
      { status: 403 },
    );
  const { requireAuth } = await import("../user-management-worker");
  let verified = false;
  const denial = await requireAuth(c as never, async () => {
    verified = true;
  });
  if (!verified)
    return denial instanceof Response
      ? denial
      : Response.json({ error: "auth_required" }, { status: 401 });
  const auth = c.get("authContext") as
    | {
        source?: string;
        principal?: SessionPrincipal;
        isImpersonating?: boolean;
        actor?: { id: string; email: string };
        subject?: { id: string; email: string };
      }
    | undefined;
  if (
    !auth?.subject ||
    !auth.actor ||
    !["session", "oauth-token", "spoof-token"].includes(auth.source || "")
  )
    return Response.json(
      { error: "human_principal_required" },
      { status: 403 },
    );
  const sessionId = c.get("sessionId") as string | undefined;
  const verifiedCookie =
    sessionId &&
    (
      c.get("authService") as {
        extractSessionFromCookie(value: string | null): string | null;
      }
    ).extractSessionFromCookie(c.req.header("cookie") || null) === sessionId;
  const transport =
    auth.source === "oauth-token" ||
    (auth.source === "spoof-token" && inputs.credentials.bearer)
      ? "bearer"
      : verifiedCookie ||
          (auth.source === "spoof-token" && !inputs.credentials.bearer)
        ? "cookie"
        : "session-header";
  const sessionCsrfToken = c.get("sessionCsrfToken") as string | undefined;
  const safe = ["GET", "HEAD", "OPTIONS"].includes(c.req.method);
  const csrfValidated =
    transport === "bearer" ||
    safe ||
    Boolean(
      sessionCsrfToken &&
      (
        c.get("authService") as {
          validateCsrfToken(a: string, b: string): boolean;
        }
      ).validateCsrfToken(sessionCsrfToken, inputs.credentials.csrf),
    );
  if (!csrfValidated)
    return Response.json({ error: "csrf_invalid" }, { status: 403 });
  const user: AuthenticatedUser = {
    id: auth.subject.id,
    registeredUserId: auth.subject.id,
    email: auth.subject.email.toLowerCase(),
    actorEmail: auth.actor.email.toLowerCase(),
    source: transport === "bearer" ? "oauth-token" : "session",
    ...(sessionId ? { sessionId } : {}),
    ...(sessionCsrfToken ? { sessionCsrfToken } : {}),
  };
  return {
    kind: "human",
    user,
    actor: { id: auth.actor.id, email: auth.actor.email },
    mechanism: auth.isImpersonating
      ? "impersonation"
      : auth.source === "oauth-token"
        ? "oauth"
        : "session",
    transport,
    csrfValidated,
    ...(auth.source === "session" && typeof auth.principal === "object"
      ? { sessionComputerId: auth.principal.computerId } : {}),
  };
};
