import assert from "node:assert/strict";
import test from "node:test";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import managedRegistry from "../../../pipeline-app/data/managed-device-registry.json";
import { normalizeManagedDeviceRegistry } from "./managed-device-registry-types";
import { Hono } from "hono";
import { JSDOM } from "jsdom";
import { AuthorizationService } from "../services/authorization-service";
import publicApp from "./public-api-worker";
import {
  createRemoteRequestMiddleware,
  registerRemoteAccessWorkerApp,
} from "./remote-access/worker-app";
const remoteApp = new Hono();
registerRemoteAccessWorkerApp(remoteApp, { standalone: true });
import { getAuthorizedRemoteContext } from "./remote-access/authorized-context";
import {
  collectRemoteRequestScope,
  resolveRemoteRouteInputs,
} from "./remote-access/request-scope";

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
    async get(key: string, type?: string | { type?: string }) {
      const value = values.get(key) ?? null;
      return (type === "json" || typeof type === 'object' && type?.type === 'json') && value
        ? JSON.parse(value)
        : value;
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
const cookieFor = async (env: ReturnType<typeof createEnv>, email: string, userId = 'security-test-user') => {
  const service = new AuthorizationService(env.USER_SESSIONS as never, {
    sessionSigningKey: env.SESSION_HMAC_SECRET,
  });
  const session = await service.createSession({
    id: userId,
    email,
  } as never);
  return `aglit_session_id=${service.toSessionCookieValue(session)}`;
};
const bootstrapFrom = (html: string) =>
  JSON.parse(html.match(/window\.__AGLIT_REMOTE_BOOTSTRAP__ = (.*?);/)![1]);

const devDeviceKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey;
const devDevicePublicKey = devDeviceKey.export({ type: 'spki', format: 'pem' }).toString();
const devDeviceFingerprint = createHash('sha256')
  .update(devDeviceKey.export({ type: 'spki', format: 'der' }))
  .digest('hex');

const withPasskeyAuthority = <T extends ReturnType<typeof createEnv>>(env: T) =>
  Object.assign(env, {
    PASSKEY_STATE: {
      idFromName(name: string) { return name; },
      get() {
        return { async fetch() { return Response.json({ enabled: false, allowed: true, count: 0, version: '1' }); } };
      },
    },
  });

const enrollDevDevice = async (env: ReturnType<typeof createEnv>) => {
  await env.SCOPED_REMOTE_DEVICES.put(
    `workspace-device:global:device:${encodeURIComponent(deviceId)}`,
    JSON.stringify({
      deviceId,
      enabled: true,
      ownerUserId: 'security-test-user',
      publicKey: devDevicePublicKey,
      publicKeyFingerprint: devDeviceFingerprint,
    }),
  );
};

test('dev Vite source proxy requires a verified human before fetching', async (t) => {
  const env = Object.assign(withPasskeyAuthority(createEnv()), {
    ENVIRONMENT: 'development',
    DEV_VITE_SERVER_URL: 'http://127.0.0.1:5174',
    DEV_REMOTE_ACCESS_DEVICE_ID: deviceId,
  });
  await enrollDevDevice(env);
  const fetched: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    fetched.push(String(input instanceof Request ? input.url : input));
    return new Response('private source');
  });

  const anonymous = await publicApp.request('https://console.aglit.app/@fs/src/secret.ts', {}, env as never);
  assert.equal(anonymous.status, 401);
  assert.deepEqual(fetched, []);

  const cookie = await cookieFor(env, approvedEmail);
  const authorized = await publicApp.request(
    'https://console.aglit.app/@fs/src/secret.ts',
    { headers: { cookie } },
    env as never,
  );
  assert.equal(authorized.status, 200);
  assert.equal(await authorized.text(), 'private source');
  assert.deepEqual(fetched, ['http://127.0.0.1:5174/@fs/src/secret.ts']);

  const lowAccessCookie = await cookieFor(env, 'low-access@security.invalid', 'low-access-user');
  const lowAccess = await publicApp.request(
    'https://console.aglit.app/@fs/src/secret.ts',
    { headers: { cookie: lowAccessCookie } },
    env as never,
  );
  assert.equal(lowAccess.status, 403);
  assert.deepEqual(fetched, ['http://127.0.0.1:5174/@fs/src/secret.ts']);
});

test('dev Vite source proxy refuses non-loopback origins and non-development environments', async (t) => {
  const env = Object.assign(withPasskeyAuthority(createEnv()), {
    ENVIRONMENT: 'development',
    DEV_VITE_SERVER_URL: 'https://source.example.invalid',
  });
  const cookie = await cookieFor(env, approvedEmail);
  let fetched = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    fetched += 1;
    return new Response('private source');
  });
  for (const environment of ['development', 'staging', 'production']) {
    env.ENVIRONMENT = environment;
    const response = await publicApp.request(
      'https://console.aglit.app/@fs/src/secret.ts',
      { headers: { cookie } },
      env as never,
    );
    assert.equal(response.status, 404);
  }
  assert.equal(fetched, 0);
});

test('dev remote-user-access stays on the canonical encrypted device route', async (t) => {
  const env = Object.assign(withPasskeyAuthority(createEnv()), { ENVIRONMENT: 'development' });
  const cookie = await cookieFor(env, approvedEmail);
  const fetched: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    fetched.push(String(input instanceof Request ? input.url : input));
    return Response.json({ unexpected: true });
  });
  const response = await publicApp.request(
    `https://console.aglit.app/remote-access/api/system/remote-user-access?deviceId=${deviceId}`,
    { headers: { cookie } },
    env as never,
  );
  assert.notEqual(response.status, 403);
  assert.ok(fetched.every(target => new URL(target).pathname !== '/system/remote-user-access'));
});

test('pipeline host dispatches only the exact authenticated account device catalog', async () => {
  const env = withPasskeyAuthority(createEnv());
  Object.defineProperty(env.TEAM_ACCESS_STATE, 'get', {
    value: () => ({ directory: async () => [], fetch: async () => Response.json({ authorizedDeviceIds: [] }) }),
  });
  const cookie = await cookieFor(env, approvedEmail);
  const authorized = await publicApp.request(
    'https://pipelines.aglit.ai/users/me/remote-pipeline-devices',
    { headers: { cookie } },
    env as never,
  );
  assert.equal(authorized.status, 200);
  assert.equal((await authorized.json() as { transport?: string }).transport, 'device-encrypted');

  const anonymous = await publicApp.request(
    'https://pipelines.aglit.ai/users/me/remote-pipeline-devices',
    {},
    env as never,
  );
  assert.equal(anonymous.status, 401);
  const variant = await publicApp.request(
    'https://pipelines.aglit.ai/users/me/remote-pipeline-devices/extra',
    { headers: { cookie } },
    env as never,
  );
  assert.equal(variant.status, 403);
});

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
    `https://console.aglit.ai/remote-access?workspaceId=${workspaceId}`,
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
  const cookie = await cookieFor(env, approvedEmail);
  app.use("*", createRemoteRequestMiddleware());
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
      { headers: { cookie } },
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
        { headers: { cookie } },
        env as never,
      )
    ).status,
    200,
  );
  assert.equal(dispatched, 1);
});

test("app-root stale selection recovers without granting device access", async () => {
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
    assert.equal(response.status, email === approvedEmail ? 200 : 302);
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

test("retired workspace vanity headers cannot grant metadata, login branding or dispatch", async () => {
  for (const app of [publicApp, remoteApp]) {
    const env = createEnv(),
      cookie = await cookieFor(env, approvedEmail);
    for (const credentials of [{}, { cookie }]) {
      const response = await app.request(
        `https://console.aglit.ai/remote-access?workspaceId=${workspaceId}`,
        { headers: { ...credentials, "x-aglit-vanity-subdomain": "aglit" } },
        env as never,
      );
      assert.equal(response.status, 410);
      assert.deepEqual(await response.json(), {
        error: "workspace_vanity_retired",
      });
      assert.deepEqual(env.counts, { assets: 0, tunnels: 0 });
    }
  }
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
  assert.ok([200, 401, 404].includes(auth.status));
  assert.doesNotMatch(
    await auth.text(),
    /Brian|591197d57223499c|managedWorkspaces/,
  );
  assert.equal(env.counts.tunnels, 0);
});

test("explicit custom workspace requires authorized workspace membership", async () => {
  const env = createEnv();
  const app = new Hono();
  let dispatched = 0;
  const cookie = await cookieFor(env, approvedEmail);
  app.use("*", createRemoteRequestMiddleware());
  app.get("*", (c) => {
    dispatched++;
    return c.json({ authorized: true });
  });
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
    cookie,
    "x-aglit-resolved-workspace-id": "custom-workspace",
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
  const fake = {
    ...headers,
    "x-aglit-resolved-workspace-id": "invented-workspace",
  };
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
    for (const signedApp of [remoteApp, publicApp]) {
      const valid = await signedApp.request(
        `https://console.aglit.ai${path}`,
        { headers: headersFor("GET", path) },
        env as never,
      );
      // Current master retires provider-terminated realtime relay handlers.
      // A valid proof reaches that explicit contract; invalid proofs below still
      // fail at the authentication boundary before the retirement handler.
      assert.equal(valid.status, 410);
      assert.deepEqual(await valid.json(), {
        error: "Direct WebRTC with an authenticated encrypted runtime session is required.",
        code: "direct_webrtc_required",
        transport: "direct-webrtc",
      });
      assert.equal(
        (
          await signedApp.request(
            `https://console.aglit.ai${path}`,
            {},
            env as never,
          )
        ).status,
        401,
      );
      const forged = headersFor("GET", path);
      forged["x-aglit-request-signature"] = "aW52YWxpZA";
      const invalid = await signedApp.request(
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
      const mismatch = await signedApp.request(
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
      const changedBody = await signedApp.request(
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
      const cookie = await cookieFor(env, approvedEmail);
      for (const malformed of [
        path + `?deviceId=${otherDeviceId}`,
        path.replace("/remote-access/api/", "/remote-access//api/"),
        path.replace(
          "/agents/agent/orchestration",
          "/sessions/runtime/tracks/update",
        ),
      ]) {
        const requestMethod = malformed.endsWith("tracks/update")
          ? "PUT"
          : "GET";
        const signedPath = malformed.split("?")[0];
        const denied = await signedApp.request(
          `https://console.aglit.ai${malformed}`,
          {
            method: requestMethod,
            headers: { ...headersFor(requestMethod, signedPath), cookie },
          },
          env as never,
        );
        assert.equal(denied.status, 403, malformed);
      }
      const partial = await signedApp.request(
        `https://console.aglit.ai${path}`,
        { headers: { cookie, "x-aglit-request-signature": "partial" } },
        env as never,
      );
      assert.equal(partial.status, 401);
    }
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

test("canonical aliases choose the approved device consistently despite a stale foreign cookie", async () => {
  for (const app of [publicApp, remoteApp]) {
    for (const target of [
      `device_id=${deviceId}`,
      `agent=agent%40${deviceId}`,
    ]) {
      const env = createEnv();
      const cookie = `${await cookieFor(env, approvedEmail)}; aglit_chat_device_id=${otherDeviceId}`;
      const response = await app.request(
        `https://console.aglit.ai/remote-access/api/auth?${target}`,
        { headers: { cookie } },
        env as never,
      );
      assert.equal(response.status, 200);
      assert.equal(
        ((await response.json()) as { selectedDeviceId: string })
          .selectedDeviceId,
        deviceId,
      );
    }
  }
});

test("workspace-only context cannot select global approved devices from a foreign workspace", async (t) => {
  for (const app of [publicApp, remoteApp]) {
    const env = createEnv();
    const cookie = await cookieFor(env, approvedEmail);
    await env.USER_REGISTRY.put(
      "aglit-reference-by-id:foreign-workspace",
      "foreign-ref",
    );
    await env.USER_REGISTRY.put(
      "foreign-ref",
      JSON.stringify({
        id: "foreign-workspace",
        scopeType: "company",
        scopeId: "foreign.invalid",
      }),
    );
    t.mock.method(globalThis, "fetch", async () => {
      env.counts.tunnels++;
      return new Response("unexpected");
    });
    const response = await app.request(
      "https://console.aglit.ai/remote-access/api/auth?workspaceId=foreign-workspace",
      { headers: { cookie } },
      env as never,
    );
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: "device_forbidden" });
    assert.deepEqual(env.counts, { assets: 0, tunnels: 0 });
  }
});

test("one frozen request context owns aliases, target and authorization for both middleware installations", async () => {
  const env = createEnv();
  const cookie = await cookieFor(env, approvedEmail);
  let reads = 0;
  const get = env.USER_TUNNELS.get;
  env.USER_TUNNELS.get = async (...args) => {
    reads++;
    return get(...args);
  };
  const app = new Hono();
  app.use("*", createRemoteRequestMiddleware());
  app.use("*", createRemoteRequestMiddleware());
  app.get("*", (c) => {
    const context = getAuthorizedRemoteContext(c);
    assert.equal(context.deviceId, deviceId);
    assert.ok(Object.isFrozen(context));
    assert.ok(Object.isFrozen(context.principal));
    assert.ok(Object.isFrozen(context.visibleDevices));
    assert.ok(Object.isFrozen(context.inputs.claims.deviceIds));
    assert.ok(Object.isFrozen(context.inputs.credentials.cookies));
    return c.json({ selected: context.deviceId });
  });
  for (const path of [
    `/employees/${deviceId}`,
    `/remote-access/api/devices/${deviceId}/health`,
    `/remote-access/api/agents/agent%40${deviceId}/health`,
  ]) {
    const response = await app.request(
      `https://console.aglit.ai${path}`,
      {
        headers: { cookie: `${cookie}; aglit_chat_device_id=${otherDeviceId}` },
      },
      env as never,
    );
    assert.equal(response.status, 200);
  }
  assert.equal(reads, 3);
  const parsed = resolveRemoteRouteInputs(
    new Request(
      `https://console.aglit.ai/remote-access/api/auth?device_id=${deviceId}`,
      { headers: { cookie: `aglit_chat_device_id =${otherDeviceId}` } },
    ),
  );
  assert.equal(parsed.target.deviceId, deviceId);
  assert.deepEqual(parsed.claims.deviceIds, [deviceId]);
});

const sessionFor = async (env: ReturnType<typeof createEnv>) => {
  const service = new AuthorizationService(env.USER_SESSIONS as never, {
    sessionSigningKey: env.SESSION_HMAC_SECRET,
  });
  const session = await service.createSession({
    id: "security-test-user",
    email: approvedEmail,
  } as never);
  const value = service.toSessionCookieValue(session);
  return {
    cookie: `aglit_session_id=${value}`,
    csrf: session.csrfToken,
    value,
  };
};

test("session mutations enforce CSRF and machine failures cannot downgrade to an ambient human", async () => {
  const env = createEnv(),
    session = await sessionFor(env);
  let dispatched = 0;
  const app = new Hono();
  app.use("*", createRemoteRequestMiddleware());
  app.all("*", (c) => {
    dispatched++;
    return c.json({ kind: getAuthorizedRemoteContext(c).principal.kind });
  });
  const path = `https://console.aglit.ai/remote-access/api/system/health?deviceId=${deviceId}`;
  const request = async (headers: Record<string, string>) =>
    app.request(
      path,
      {
        method: "POST",
        headers: { cookie: session.cookie, ...headers },
        body: "{}",
      },
      env as never,
    );
  assert.equal((await request({})).status, 403);
  assert.equal(dispatched, 0);
  assert.equal((await request({ "x-aglit-csrf": session.csrf })).status, 200);
  assert.equal(dispatched, 1);
  for (const marker of [
    "x-aglit-device-id",
    "x-aglit-request-timestamp",
    "x-aglit-signed-path",
    "x-aglit-body-sha256",
    "x-aglit-signature-version",
    "x-aglit-signature-algorithm",
  ]) {
    assert.equal(
      (await request({ "x-aglit-csrf": session.csrf, [marker]: "incomplete" }))
        .status,
      403,
    );
  }
  assert.equal(dispatched, 1);
  // Browser remote-session signing shares nonce/signature names, not machine markers.
  assert.equal(
    (
      await request({
        "x-aglit-csrf": session.csrf,
        "x-aglit-request-nonce": "user-nonce",
        "x-aglit-request-signature": "user-runtime-signature",
      })
    ).status,
    200,
  );
});

test("cookie WebSockets require the supported browser Origin", async () => {
  for (const mount of ["single", "duplicate"]) {
    const env = createEnv(),
      session = await sessionFor(env);
    let dispatched = 0;
    const app = new Hono();
    app.use("*", createRemoteRequestMiddleware());
    if (mount === "duplicate") app.use("*", createRemoteRequestMiddleware());
    app.get("*", (c) => {
      dispatched++;
      return c.json({ target: getAuthorizedRemoteContext(c).deviceId });
    });
    const path = `https://console.aglit.ai/remote-access/api/events?deviceId=${deviceId}`;
    for (const [origin, status] of [
      ["https://console.aglit.ai", 200],
      ["https://foreign.invalid", 403],
    ] as const) {
      const response = await app.request(
        path,
        {
          headers: {
            cookie: session.cookie,
            Upgrade: "websocket",
            Origin: origin,
          },
        },
        env as never,
      );
      assert.equal(response.status, status);
    }
    assert.equal(dispatched, 1);
    const malformedAuth = await app.request(
      path,
      {
        headers: {
          cookie: session.cookie,
          Upgrade: "websocket",
          Origin: "https://foreign.invalid",
          Authorization: "Basic ignored",
        },
      },
      env as never,
    );
    assert.equal(malformedAuth.status, 403);
  }
});

test("verified attribution cannot be substituted for a human principal; authentication outages are terminal", async () => {
  const env = createEnv(),
    session = await sessionFor(env);
  let dispatched = 0;
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("authenticatedUser", {
      id: "security-test-user",
      email: approvedEmail,
    });
    await next();
  });
  app.use("*", createRemoteRequestMiddleware());
  app.get("*", (c) => {
    dispatched++;
    return c.json({ metadata: true });
  });
  const response = await app.request(
    `https://console.aglit.ai/employees/${deviceId}`,
    { headers: { cookie: session.cookie } },
    env as never,
  );
  assert.equal(response.status, 403);
  assert.equal(dispatched, 0);
  for (const mounted of [publicApp, remoteApp]) {
    const unavailable = createEnv();
    unavailable.USER_SESSIONS.get = async () => {
      throw new Error("synthetic service outage");
    };
    const denied = await mounted.request(
      `https://console.aglit.ai/employees/${deviceId}`,
      { headers: { cookie: session.cookie } },
      unavailable as never,
    );
    assert.equal(denied.status, 503);
    assert.deepEqual(unavailable.counts, { assets: 0, tunnels: 0 });
  }
});

test("pipeline session handoff preserves its exact self-authenticated bootstrap", async () => {
  const env = createEnv(),
    session = await sessionFor(env);
  const response = await publicApp.request(
    "https://pipeline.aglit.ai/remote-access/api/session/sync",
    {
      method: "POST",
      headers: {
        Origin: "https://aglit.ai",
        "content-type": "application/json",
        cookie: session.cookie,
      },
      body: JSON.stringify({
        sessionId: session.value,
        csrfToken: session.csrf,
      }),
    },
    env as never,
  );
  assert.equal(response.status, 200);
  assert.match(response.headers.get("set-cookie") || "", /aglit_session_id=/);
});

test("public static and bootstrap exceptions cannot authorize other methods or route suffixes", async () => {
  for (const app of [publicApp, remoteApp]) {
    const env = createEnv();
    for (const [method, path] of [
      ["POST", "/remote-access/assets/secret.js"],
      ["PUT", "/remote-access/api/workspace-branding/logo"],
      ["GET", "/remote-access/api/notification-assets/token/extra"],
      ["GET", "/remote-access/api/session/sync/extra"],
    ]) {
      const response = await app.request(
        `https://console.aglit.ai${path}`,
        { method },
        env as never,
      );
      assert.equal(response.status, 401, `${method} ${path}`);
      assert.deepEqual(env.counts, { assets: 0, tunnels: 0 });
    }
  }
});

test("current disabled or hidden registration overrides stale enabled unmanaged ownership", async () => {
  for (const record of [
    { deviceId: "owned-device", enabled: false },
    {
      deviceId: "owned-device",
      enabled: true,
      runtimeTarget: "host",
      managedByRegistry: true,
    },
  ]) {
    const env = createEnv(),
      cookie = await cookieFor(env, approvedEmail);
    let dispatched = 0;
    await env.USER_TUNNELS.put(
      "security-test-user",
      JSON.stringify({
        userId: "security-test-user",
        devices: [{ deviceId: "owned-device", enabled: true }],
      }),
    );
    await env.SCOPED_REMOTE_DEVICES.put(
      "workspace-device:global:device:owned-device",
      JSON.stringify(record),
    );
    const app = new Hono();
    app.use("*", createRemoteRequestMiddleware());
    app.get("*", (c) => {
      dispatched++;
      return c.json({ metadata: true });
    });
    const denied = await app.request(
      "https://console.aglit.ai/employees/owned-device",
      { headers: { cookie } },
      env as never,
    );
    assert.equal(denied.status, 403);
    assert.equal(dispatched, 0);
    assert.deepEqual(env.counts, { assets: 0, tunnels: 0 });
  }
});

test("stale remote-session and challenge routing cannot leave the approved device set", async () => {
  for (const mounted of [publicApp, remoteApp]) {
    const env = createEnv(),
      session = await sessionFor(env);
    const hash = createHash("sha256").update("stale-token").digest("hex");
    await env.USER_SESSIONS.put(
      `remote-session-device:security-test-user:${hash}`,
      JSON.stringify({ deviceId: otherDeviceId }),
    );
    await env.USER_SESSIONS.put(
      "challenge-device:security-test-user:stale-challenge",
      JSON.stringify({ deviceId: otherDeviceId }),
    );
    for (const [method, path, body] of [
      ["GET", "/remote-access/api/auth?remoteSession=stale-token", undefined],
      [
        "POST",
        "/remote-access/api/auth",
        JSON.stringify({ challengeId: "stale-challenge" }),
      ],
    ] as const) {
      const denied = await mounted.request(
        `https://console.aglit.ai${path}`,
        {
          method,
          headers: {
            cookie: session.cookie,
            "x-aglit-csrf": session.csrf,
            "content-type": "application/json",
          },
          body,
        },
        env as never,
      );
      assert.equal(denied.status, 403);
      assert.deepEqual(env.counts, { assets: 0, tunnels: 0 });
    }
  }
});
