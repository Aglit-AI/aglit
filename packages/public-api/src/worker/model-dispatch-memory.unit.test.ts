import { it, mock } from "node:test";
import assert from "node:assert/strict";
import {
  createHash,
  generateKeyPairSync,
  verify,
  webcrypto,
} from "node:crypto";
import { Hono } from "hono";
import {
  createModelsWorker,
  resolveProxyPath,
  isTransientModelWorkerResponse,
  shouldRetryTransientModelWorkerAttempt,
} from "./models-worker";
import { readAuthenticatedModelBody } from "./model-request-body";

it("hands the same authenticated Request through Hono, signs exact UTF8 bytes, and streams SSE", async () => {
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: webcrypto,
  });
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const original = JSON.stringify({
    input: "你好 😀",
    tools: [{ name: "request_user_input" }, { name: "p1_system" }],
    stream: true,
  });
  const request = new Request(
    "https://console.aglit.ai/api/models/v1/responses",
    {
      method: "POST",
      body: original,
      headers: {
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(original)),
      },
    },
  );
  const read = mock.method(request, "arrayBuffer");
  const clone = mock.method(request, "clone");
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  const upstream = mock.method(
    globalThis,
    "fetch",
    async (url: any, init: any) => {
      assert.equal(url, "https://test-origin.invalid/v1/responses");
      const body = Buffer.from(init.body);
      assert.deepEqual(JSON.parse(body.toString()), {
        input: "你好 😀",
        tools: [{ name: "p1_system" }],
        stream: true,
      });
      const h = new Headers(init.headers);
      assert.equal(h.get("content-length"), null);
      const hash = createHash("sha256").update(body).digest("hex");
      assert.equal(h.get("x-aglit-body-sha256"), hash);
      const canonical = [
        "method=POST",
        "path=/v1/responses",
        "timestamp=" + h.get("x-aglit-request-timestamp"),
        "nonce=" + h.get("x-aglit-request-nonce"),
        "workerId=mike",
        "bodySha256=" + hash,
      ].join("\n");
      assert.ok(
        verify(
          "RSA-SHA256",
          Buffer.from(canonical),
          keys.publicKey,
          Buffer.from(h.get("x-aglit-request-signature")!, "base64url"),
        ),
      );
      return new Response(stream, {
        headers: { "content-type": "text/event-stream" },
      });
    },
  );
  const app = new Hono();
  app.use("*", async (c, next) => {
    const body = await readAuthenticatedModelBody(c.req.raw);
    assert.equal(
      createHash("sha256").update(new Uint8Array(body)).digest("hex"),
      createHash("sha256").update(original).digest("hex"),
    );
    (c as any).set("authenticatedUser", {
      id: "owner",
      userId: "owner",
      email: "owner@aglit.ai",
      deviceId: "memory-test",
    });
    await next();
  });
  app.route(
    "/api/models",
    createModelsWorker({ requireAuth: async (_c: any, next: any) => next() }),
  );
  try {
    const response = await app.fetch(request, {
      MODEL_WORKER_BASE_URL: "https://test-origin.invalid",
      AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY: keys.privateKey
        .export({ type: "pkcs8", format: "pem" })
        .toString(),
      MODEL_COMPANY_ALLOWLIST: {
        get: async (key: string) =>
          key === "device:memory-test"
            ? { enabled: true, companies: [{ id: "aglit.ai", name: "Aglit" }] }
            : null,
      },
    });
    assert.equal(response.status, 200);
    assert.equal(read.mock.callCount(), 1);
    assert.equal(clone.mock.callCount(), 0);
    assert.equal(upstream.mock.callCount(), 1);
    assert.equal(await isTransientModelWorkerResponse(response), false);
    controller.enqueue(
      new TextEncoder().encode('data: {"type":"response.completed"}\n\n'),
    );
    controller.close();
    assert.match(await response.text(), /response.completed/);
    assert.equal(
      shouldRetryTransientModelWorkerAttempt("POST", 1, 5, true),
      false,
    );
    assert.equal(
      resolveProxyPath(
        "https://console.aglit.ai/api/models/backend-api/codex/responses",
        "POST",
      ),
      "/backend-api/codex/responses",
    );
  } finally {
    mock.restoreAll();
  }
});
