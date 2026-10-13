import assert from "node:assert/strict";
import test from "node:test";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import managedRegistry from "./managed-device-registry.json";
import { normalizeManagedDeviceRegistry } from "./managed-device-registry-types";
import { Hono } from "hono";
import { JSDOM } from "jsdom";
import { AuthorizationService } from "../services/authorization-service";
import publicApp from "./public-api-worker";
import {
  authorizeRemoteRequestScope,
  registerRemoteAccessWorkerApp,
} from "./remote-access/worker-app";
const remoteApp = new Hono();
registerRemoteAccessWorkerApp(remoteApp, { standalone: true });
import { collectRemoteRequestScope } from "./remote-access/request-scope";

// The Node fixture applies the actual shell callbacks through a DOM parser.
// Cloudflare supplies HTMLRewriter in production; this suite exercises auth and
// emitted bootstrap content, not streaming HTML transformation.
class TestHtmlRewriter {
  handlers: Array<[string, { element(element: unknown): void }]> = [];
  on(selector: string, handler: { element(element: unknown): void }) {
    this.handlers.push([selector, handler]);
    return this;
  }
  transform(response: Response) {
    const handlers = this.handlers;
    return new Response(
      new ReadableStream({
        async start(controller) {
          try {
            const dom = new JSDOM(await response.text());
            for (const [selector, handler] of handlers) {
              for (const element of dom.window.document.querySelectorAll(
                selector,
              )) {
                handler.element({
                  getAttribute: (name: string) => element.getAttribute(name),
                  setAttribute: (name: string, value: string) =>
                    element.setAttribute(name, value),
                  setInnerContent: (text: string) => {
                    element.textContent = text;
                  },
                  prepend: (html: string) =>
                    element.insertAdjacentHTML("afterbegin", html),
                  remove: () => element.remove(),
                });
              }
            }
            controller.enqueue(new TextEncoder().encode(dom.serialize()));
            dom.window.close();
            controller.close();
          } catch (error) {
            controller.error(error);
          }
        },
      }),
      { headers: response.headers },
    );
  }
}
Object.defineProperty(globalThis, "HTMLRewriter", {
  value: TestHtmlRewriter,
  configurable: true,
});

const deviceId = "591197d57223499c";
const workspaceId = "5c380cb04542b8c3a1d56ae108cd7c7d";
const otherDeviceId = "17c125cde5b5f413";
const approvedEmail = "approved@security.invalid";
const createKv = () => {
  const values = new Map<string, string>();
  return {
    async get(key: string, type?: string) {
      const value = values.get(key) ?? null;
      return type === "json" && value ? JSON.parse(value) : value;
    },
    async put(key: string, value: string) {
      values.set(key, value);
    },
    async delete(key: string) {
      values.delete(key);
    },
    async list() {
      return { keys: [], list_complete: true };
    },
  };
};
const createEnv = () => {
  const counts = { assets: 0, tunnels: 0 };
  return {
    counts,
    USER_REGISTRY: createKv(),
    EMAIL_TO_USER_ID: createKv(),
    USER_SESSIONS: createKv(),
    USER_TUNNELS: createKv(),
    PUSH_DEVICES: createKv(),
    SCOPED_REMOTE_DEVICES: createKv(),
    SUBDOMAIN_REGISTRY: createKv(),
    SUBSCRIPTION_REGISTRY: createKv(),
    DEMO_REQUESTS: createKv(),
    ENVIRONMENT: "production",
    DOMAIN_NAME: "aglit.ai",
    SESSION_HMAC_SECRET: "security-regression-test-key",
    GOOGLE_CLIENT_ID: "test-client",
    GOOGLE_CLIENT_SECRET: "test-secret",
    CLOUDFLARE_ACCOUNT_ID: "test-account",
    STRIPE_SECRET_KEY: "sk_test",
    STRIPE_PRO_PRICE_ID: "test-pro",
    STRIPE_BUSINESS_PRICE_ID: "test-business",
    STRIPE_ENTERPRISE_PRICE_ID: "test-enterprise",
    STRIPE_WEBHOOK_SECRET: "whsec_test",
    TEAM_ACCESS_STATE: {
      idFromName(name: string) {
        return name;
      },
      get() {
        return {
          async fetch(_url: string, init: RequestInit) {
            const { operation } = JSON.parse(String(init.body));
            return Response.json({
              authorized:
                operation.email === approvedEmail &&
                operation.deviceId === deviceId,
            });
          },
        };
      },
    },
    ASSETS: {
      async fetch() {
        counts.assets++;
        return new Response(
          "<!doctype html><html><head></head><body>app-shell</body></html>",
          {
            headers: { "content-type": "text/html" },
          },
        );
      },
    },
  };
};
const cookieFor = async (env: ReturnType<typeof createEnv>, email: string) => {
  const service = new AuthorizationService(env.USER_SESSIONS as never, {
    sessionSigningKey: env.SESSION_HMAC_SECRET,
  });
  const session = await service.createSession({
    id: "security-test-user",
    email,
  } as never);
  return `aglit_session_id=${service.toSessionCookieValue(session)}`;
};
const bootstrapFrom = (html: string) =>
  JSON.parse(html.match(/window\.__AGLIT_REMOTE_BOOTSTRAP__ = (.*?);/)![1]);

test("low-access employee and chat navigation stop before bootstrap, assets or tunnels", async (t) => {
  const env = createEnv();
  const cookie = await cookieFor(env, "no-access@security.invalid");
  t.mock.method(globalThis, "fetch", async () => {
    env.counts.tunnels++;
    return new Response("unexpected upstream");
  });
  for (const method of ["GET", "HEAD"]) {
    for (const path of [
      `/employees/${deviceId}`,
      `/employees/${deviceId}/chats/11111111-1111-4111-8111-111111111111`,
    ]) {
      const response = await publicApp.request(
        `https://console.aglit.ai${path}`,
        {
          method,
          headers: {
            cookie,
            Accept: "text/html",
            "Sec-Fetch-Dest": "document",
          },
        },
        env as never,
      );
      assert.equal(response.status, 403);
      assert.equal(response.headers.get("location"), null);
      assert.doesNotMatch(
        await response.text(),
        /Brian|managedWorkspaces|allowedEmailPatterns|__AGLIT_REMOTE_BOOTSTRAP__/,
      );
    }
  }
  assert.deepEqual(env.counts, { assets: 0, tunnels: 0 });
});

test("anonymous employee navigation retains the metadata-free login redirect", async () => {
  const env = createEnv();
  const response = await publicApp.request(
    `https://console.aglit.ai/employees/${deviceId}`,
    {
      headers: { Accept: "text/html", "Sec-Fetch-Dest": "document" },
    },
    env as never,
  );
  assert.equal(response.status, 302);
  assert.match(response.headers.get("location")!, /^\/\?login=1&redirectTo=/);
  assert.equal(await response.text(), "");
  assert.equal(env.counts.assets, 0);
});

test("approved viewers still receive the employee bootstrap", async () => {
  const env = createEnv();
  const cookie = await cookieFor(env, approvedEmail);
  const response = await publicApp.request(
    `https://console.aglit.ai/employees/${deviceId}`,
    {
      headers: { cookie, Accept: "text/html" },
    },
    env as never,
  );
  assert.equal(response.status, 200);
  const bootstrap = bootstrapFrom(await response.text());
  assert.equal(bootstrap.selectedDeviceId, deviceId);
  assert.equal(bootstrap.selectedDeviceName, "Brian");
  assert.equal(env.counts.assets, 1);
});

test("all conflicting path, query, composite-agent, cookie and resolution-header scopes are checked", async (t) => {
  const env = createEnv();
  const cookie = await cookieFor(env, approvedEmail);
  t.mock.method(globalThis, "fetch", async () => {
    env.counts.tunnels++;
    return new Response("unexpected upstream");
  });
  const cases = [
    [`/employees/${otherDeviceId}?deviceId=${deviceId}`, {}],
    [
      `/remote-access/api/employees/${otherDeviceId}/chats/chat/remote-desktop/realtime/agents/agent/orchestration`,
      {},
    ],
    [
      `/employees/${deviceId}?deviceId=${deviceId}&deviceId=${otherDeviceId}`,
      {},
    ],
    [`/employees/${deviceId}?agentId=agent%40${otherDeviceId}`, {}],
    [`/employees/${deviceId}?device_id=${otherDeviceId}`, {}],
    [
      `/employees/${deviceId}`,
      {
        "x-aglit-resolved-device-id": otherDeviceId,
        "x-forwarded-host": "aglit.aglit.ai",
      },
    ],
    [
      "/remote-access/api/auth",
      {
        "x-aglit-resolved-device-id": otherDeviceId,
        "x-original-host": "aglit.aglit.ai",
      },
    ],
    [
      `/employees/${deviceId}`,
      {
        "x-aglit-resolved-workspace-id": "unknown-workspace",
        "x-aglit-proxy-target-host": "aglit.aglit.ai",
      },
    ],
    [
      "/remote-access/api/auth",
      { cookie: `${cookie}; aglit_chat_device_id=${otherDeviceId}` },
    ],
    [
      "/remote-access/api/auth",
      { cookie: `${cookie}; aglit_chat_device_id =${otherDeviceId}` },
    ],
    [
      `/remote-access/api/auth?device_id=${deviceId}`,
      { cookie: `${cookie}; aglit_chat_device_id=${otherDeviceId}` },
    ],
    [
      `/remote-access/api/auth?agent=agent%40${deviceId}`,
      { cookie: `${cookie}; aglit_chat_device_id=${otherDeviceId}` },
    ],
    [
      `/remote-access/api/devices/${deviceId}/system/health`,
      { cookie: `${cookie}; aglit_chat_device_id=${otherDeviceId}` },
    ],
    [
      `/remote-access/api/agents/agent%40${deviceId}/health`,
      { cookie: `${cookie}; aglit_chat_device_id=${otherDeviceId}` },
    ],
  ] as const;
  for (const [path, extraHeaders] of cases) {
    const response = await publicApp.request(
      `https://console.aglit.ai${path}`,
      {
        headers: { cookie, Accept: "application/json", ...extraHeaders },
      },
      env as never,
    );
    assert.equal(response.status, 403, path);
    assert.deepEqual(await response.json(), { error: "device_forbidden" });
  }
  assert.deepEqual(env.counts, { assets: 0, tunnels: 0 });
});

test("workspace-only bootstrap lists only devices the viewer can access", async () => {
  const env = createEnv();
  const cookie = await cookieFor(env, approvedEmail);
  const response = await publicApp.request(
    `https://aglit.aglit.ai/remote-access?workspaceId=${workspaceId}`,
    {
      headers: {
        cookie,
        Accept: "text/html",
        "x-aglit-resolved-workspace-id": workspaceId,
      },
    },
    env as never,
  );
  assert.equal(response.status, 200);
  const bootstrap = bootstrapFrom(await response.text());
  assert.deepEqual(
    bootstrap.availableDevices.map(
      (device: { deviceId: string }) => device.deviceId,
    ),
    [deviceId],
  );
  assert.equal(bootstrap.selectedDeviceId, deviceId);
});

test("workspace auth fallback uses the selected authorized employee metadata", async (t) => {
  const env = createEnv();
  const cookie = await cookieFor(env, approvedEmail);
  t.mock.method(globalThis, "fetch", async () => {
    env.counts.tunnels++;
    throw new Error("Auth preflight must not reach a tunnel");
  });
  await env.USER_TUNNELS.put(
    "google_100000000000000000001",
    JSON.stringify({
      userId: "google_100000000000000000001",
      devices: [
        { deviceId, enabled: true, lastSeen: new Date().toISOString() },
      ],
    }),
  );
  const response = await publicApp.request(
    `https://console.aglit.ai/remote-access/api/auth?workspaceId=${workspaceId}`,
    {
      headers: { cookie, Accept: "application/json" },
    },
    env as never,
  );
  assert.equal(response.status, 200);
  const payload = (await response.json()) as {
    selectedDeviceId?: string;
    aglitAccess?: {
      primaryAssistantAgentId?: string;
      primaryAssistantName?: string;
    };
  };
  assert.equal(payload.selectedDeviceId, deviceId);
  assert.equal(
    payload.aglitAccess?.primaryAssistantAgentId,
    "aglit-brian-agent",
  );
  assert.equal(payload.aglitAccess?.primaryAssistantName, "Brian");
  assert.equal(env.counts.tunnels, 0);
});

test("unmanaged global records and invented identifiers do not grant access; owned devices do", async () => {
  const env = createEnv();
  const app = new Hono();
  let dispatched = 0;
  app.use("*", async (c, next) => {
    c.set("authenticatedUser", {
      id: "security-test-user",
      email: approvedEmail,
    });
    const denial = await authorizeRemoteRequestScope(c);
    if (denial) return denial;
    await next();
  });
  app.get("*", (c) => {
    dispatched++;
    return c.json({ bootstrap: "owned-device" });
  });
  await env.SCOPED_REMOTE_DEVICES.put(
    "workspace-device:global:device:foreign-device",
    JSON.stringify({
      deviceId: "foreign-device",
      enabled: true,
      ownerUserId: "someone-else",
    }),
  );
  for (const id of ["invented-device", "foreign-device"]) {
    const response = await app.request(
      `https://console.aglit.ai/employees/${id}`,
      {},
      env as never,
    );
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: "device_forbidden" });
  }
  assert.equal(dispatched, 0);
  await env.USER_TUNNELS.put(
    "security-test-user",
    JSON.stringify({
      userId: "security-test-user",
      devices: [{ deviceId: "owned-device", enabled: true }],
    }),
  );
  assert.equal(
    (
      await app.request(
        "https://console.aglit.ai/employees/owned-device",
        {},
        env as never,
      )
    ).status,
    200,
  );
  assert.equal(dispatched, 1);
});

test("app-root sticky device cookies cannot bypass the boundary", async () => {
  for (const email of ["no-access@security.invalid", approvedEmail]) {
    const env = createEnv();
    const cookie = `${await cookieFor(env, email)}; aglit_chat_device_id=${deviceId}`;
    const response = await publicApp.request(
      "https://console.aglit.ai/",
      {
        headers: { cookie, Accept: "text/html" },
      },
      env as never,
    );
    assert.equal(response.status, email === approvedEmail ? 200 : 403);
    if (email === approvedEmail)
      assert.equal(
        bootstrapFrom(await response.text()).selectedDeviceId,
        deviceId,
      );
    else assert.equal(env.counts.assets, 0);
  }
});

test("anonymous app root with a stale device cookie hands off to the public login shell", async () => {
  const env = createEnv();
  const headers = {
    cookie: `aglit_chat_device_id =${deviceId}`,
    Accept: "text/html",
    "Sec-Fetch-Dest": "document",
  };
  const response = await publicApp.request(
    "https://console.aglit.ai/",
    { headers },
    env as never,
  );
  assert.equal(response.status, 302);
  assert.match(response.headers.get("location")!, /^\/\?login=1/);
  assert.equal(env.counts.assets, 0);
  const login = await publicApp.request(
    "https://console.aglit.ai/?login=1",
    { headers },
    env as never,
  );
  assert.equal(login.status, 200);
  assert.doesNotMatch(
    await login.text(),
    /Brian|591197d57223499c|managedWorkspaces/,
  );
});

test("anonymous vanity login remains metadata-free while signed-in forbidden viewers are denied", async () => {
  const env = createEnv();
  const headers = {
    Accept: "text/html",
    "Sec-Fetch-Dest": "document",
    "x-aglit-vanity-subdomain": "aglit",
    "x-aglit-resolved-workspace-id": workspaceId,
  };
  const login = await publicApp.request(
    "https://console.aglit.ai/remote-access?mode=chat",
    { headers },
    env as never,
  );
  assert.equal(login.status, 200);
  assert.doesNotMatch(
    await login.text(),
    /Brian|591197d57223499c|__AGLIT_REMOTE_BOOTSTRAP__/,
  );
  const cookie = await cookieFor(env, "no-access@security.invalid");
  const forbidden = await publicApp.request(
    "https://console.aglit.ai/remote-access?mode=chat",
    { headers: { ...headers, cookie } },
    env as never,
  );
  assert.equal(forbidden.status, 403);
  assert.deepEqual(await forbidden.json(), { error: "device_forbidden" });
});

test("omitting scope never selects a revoked managed device from stale owned tunnel records", async (t) => {
  const env = createEnv();
  const cookie = await cookieFor(env, "no-access@security.invalid");
  await env.USER_TUNNELS.put(
    "security-test-user",
    JSON.stringify({
      userId: "security-test-user",
      devices: [{ deviceId, deviceName: "Brian", enabled: true }],
    }),
  );
  t.mock.method(globalThis, "fetch", async () => {
    env.counts.tunnels++;
    return new Response("unexpected tunnel");
  });
  const root = await publicApp.request(
    "https://console.aglit.ai/",
    { headers: { cookie, Accept: "text/html" } },
    env as never,
  );
  assert.equal(root.status, 200);
  assert.equal(bootstrapFrom(await root.text()), null);
  const auth = await publicApp.request(
    "https://console.aglit.ai/remote-access/api/auth",
    { headers: { cookie, Accept: "application/json" } },
    env as never,
  );
  assert.ok([401, 404].includes(auth.status));
  assert.doesNotMatch(
    await auth.text(),
    /Brian|591197d57223499c|managedWorkspaces/,
  );
  assert.equal(env.counts.tunnels, 0);
});

test("custom vanity scope requires its active registration and authorized workspace membership", async () => {
  const env = createEnv();
  const app = new Hono();
  let dispatched = 0;
  app.use("*", async (c, next) => {
    c.set("authenticatedUser", {
      id: "security-test-user",
      email: approvedEmail,
    });
    const denial = await authorizeRemoteRequestScope(c);
    if (denial) return denial;
    await next();
  });
  app.get("*", (c) => {
    dispatched++;
    return c.json({ authorized: true });
  });
  await env.SUBDOMAIN_REGISTRY.put(
    "security-team",
    JSON.stringify({
      status: "active",
      routeKind: "workspace-vanity",
      workspaceId: "custom-workspace",
    }),
  );
  await env.USER_REGISTRY.put(
    "aglit-reference-by-id:custom-workspace",
    "custom-reference",
  );
  await env.USER_REGISTRY.put(
    "custom-reference",
    JSON.stringify({
      id: "custom-workspace",
      scopeType: "company",
      scopeId: "security.invalid",
    }),
  );
  const headers = {
    "x-aglit-vanity-subdomain": "security-team",
    "x-aglit-resolved-workspace-id": "custom-workspace",
    "x-forwarded-host": "security-team.aglit.ai",
  };
  assert.equal(
    (
      await app.request(
        "https://console.aglit.ai/remote-access/api/auth",
        { headers },
        env as never,
      )
    ).status,
    403,
  );
  await env.USER_REGISTRY.put(
    "company-membership-index:user:security-test-user",
    JSON.stringify({
      memberships: [
        {
          userId: "security-test-user",
          scopeType: "company",
          scopeId: "security.invalid",
          companyId: "security.invalid",
        },
      ],
    }),
  );
  assert.equal(
    (
      await app.request(
        "https://console.aglit.ai/remote-access/api/auth",
        { headers },
        env as never,
      )
    ).status,
    200,
  );
  assert.equal(dispatched, 1);
  const fake = { ...headers, "x-aglit-vanity-subdomain": "invented-team" };
  assert.equal(
    (
      await app.request(
        "https://console.aglit.ai/remote-access/api/auth",
        { headers: fake },
        env as never,
      )
    ).status,
    403,
  );
});

test("standalone remote worker uses the same pre-dispatch denial", async (t) => {
  const env = createEnv();
  const cookie = await cookieFor(env, "no-access@security.invalid");
  t.mock.method(globalThis, "fetch", async () => {
    env.counts.tunnels++;
    return new Response("unexpected upstream");
  });
  const response = await remoteApp.request(
    `https://console.aglit.ai/employees/${deviceId}`,
    { headers: { cookie } },
    env as never,
  );
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: "device_forbidden" });
  assert.deepEqual(env.counts, { assets: 0, tunnels: 0 });
});

test("standalone signed publishers authenticate before viewer authorization with exact scope and body binding", async () => {
  const env = createEnv();
  const identity = normalizeManagedDeviceRegistry(managedRegistry).find(
    (device) => device.deviceId === deviceId,
  )!.deviceIdentity!;
  const previous = identity.publicKey;
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  identity.publicKey = String(
    keys.publicKey.export({ format: "pem", type: "spki" }),
  );
  const path = `/remote-access/api/employees/${deviceId}/chats/chat/remote-desktop/realtime/agents/agent/orchestration`;
  const headersFor = (method: string, pathname: string, body = "") => {
    const timestamp = new Date().toISOString(),
      nonce = randomUUID();
    const bodySha256 = createHash("sha256").update(body).digest("hex");
    const canonical = [
      `method=${method}`,
      `path=${pathname}`,
      `timestamp=${timestamp}`,
      `nonce=${nonce}`,
      `deviceId=${deviceId}`,
      `bodySha256=${bodySha256}`,
    ].join("\n");
    return {
      "x-aglit-device-id": deviceId,
      "x-aglit-request-timestamp": timestamp,
      "x-aglit-request-nonce": nonce,
      "x-aglit-signed-path": pathname,
      "x-aglit-body-sha256": bodySha256,
      "x-aglit-request-signature": sign(
        "RSA-SHA256",
        Buffer.from(canonical),
        keys.privateKey,
      ).toString("base64url"),
      "x-aglit-signature-version": "v1",
      "x-aglit-signature-algorithm": "RSA-SHA256",
    };
  };
  try {
    const valid = await remoteApp.request(
      `https://console.aglit.ai${path}`,
      { headers: headersFor("GET", path) },
      env as never,
    );
    assert.equal(valid.status, 200);
    assert.deepEqual(await valid.json(), {
      deviceId,
      sessionId: "chat",
      agentId: "agent",
      sessions: [],
    });
    assert.equal(
      (
        await remoteApp.request(
          `https://console.aglit.ai${path}`,
          {},
          env as never,
        )
      ).status,
      401,
    );
    const forged = headersFor("GET", path);
    forged["x-aglit-request-signature"] = "aW52YWxpZA";
    const invalid = await remoteApp.request(
      `https://console.aglit.ai${path}`,
      { headers: forged },
      env as never,
    );
    assert.equal(invalid.status, 401);
    assert.equal(
      ((await invalid.json()) as { error: string }).error,
      "invalid_signature",
    );
    const foreignPath = path.replace(deviceId, otherDeviceId);
    const mismatch = await remoteApp.request(
      `https://console.aglit.ai${foreignPath}`,
      { headers: headersFor("GET", foreignPath) },
      env as never,
    );
    assert.equal(mismatch.status, 403);
    assert.equal(
      ((await mismatch.json()) as { error: string }).error,
      "device_signature_mismatch",
    );
    const publishPath = `/remote-access/api/employees/${deviceId}/chats/chat/remote-desktop/realtime/sessions`;
    const changedBody = await remoteApp.request(
      `https://console.aglit.ai${publishPath}`,
      {
        method: "POST",
        headers: headersFor("POST", publishPath, "{}"),
        body: '{"changed":true}',
      },
      env as never,
    );
    assert.equal(changedBody.status, 401);
    assert.equal(
      ((await changedBody.json()) as { error: string }).error,
      "body_hash_mismatch",
    );
    assert.deepEqual(env.counts, { assets: 0, tunnels: 0 });
  } finally {
    identity.publicKey = previous;
  }
});

test("malformed and excessive scope hints fail before dispatch", async () => {
  assert.throws(() =>
    collectRemoteRequestScope(
      new Request("https://console.aglit.ai/employees/%ZZ"),
    ),
  );
  assert.throws(() =>
    collectRemoteRequestScope(
      new Request("https://console.aglit.ai/employees/device%2Fother"),
    ),
  );
  const query = new URLSearchParams();
  for (let index = 0; index < 17; index++)
    query.append("deviceId", `device-${index}`);
  assert.throws(() =>
    collectRemoteRequestScope(
      new Request(`https://console.aglit.ai/remote-access?${query}`),
    ),
  );
});
