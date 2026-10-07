import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import {
  readAuthenticatedModelBody,
  takeModelBody,
  removeUnsupportedInteractiveModelTools as sanitize,
} from "./model-request-body";

const encode = (text: string) => new TextEncoder().encode(text).buffer;
const decode = (body: ArrayBuffer | null) => new TextDecoder().decode(body!);

describe("model payload memory and compatibility", () => {
  it("hands authenticated bytes to dispatch without rereading or cloning", async () => {
    const request = new Request(
      "https://console.aglit.ai/api/models/v1/responses",
      { method: "POST", body: '{"input":"你好 😀"}' },
    );
    const read = mock.method(request, "arrayBuffer");
    const clone = mock.method(request, "clone");
    const authenticated = await readAuthenticatedModelBody(request);
    assert.equal(await takeModelBody(request), authenticated);
    assert.equal(read.mock.callCount(), 1);
    assert.equal(clone.mock.callCount(), 0);
    assert.equal(decode(authenticated), '{"input":"你好 😀"}');
    await assert.rejects(takeModelBody(request)); // cache consumed
    mock.restoreAll();
  });

  it("reads session-authenticated requests normally and keeps request caches separate", async () => {
    const make = (body: string) =>
      new Request("https://console.aglit.ai/", { method: "POST", body });
    const a = make("one"),
      b = make("two");
    await readAuthenticatedModelBody(a);
    await readAuthenticatedModelBody(b);
    assert.equal(decode(await takeModelBody(b)), "two");
    assert.equal(decode(await takeModelBody(a)), "one");
    assert.equal(decode(await takeModelBody(make("session"))), "session");
  });

  it("changes only top-level tools and preserves all other bytes", () => {
    const prefix =
      '{ "input" : ' +
      JSON.stringify([
        { tools: [{ name: "request_user_input" }], text: '你好 "tools": [ ]' },
      ]) +
      ', "tools" : ';
    const suffix = ', "temperature" : 1e-2 }';
    const body = encode(
      prefix +
        '[{"name":"request_user_input"},{"name":"p1_system"},null,7,["request_user_input"]]' +
        suffix,
    );
    assert.equal(
      decode(sanitize(body, "/v1/responses?stream=true")),
      prefix + '[{"name":"p1_system"},null,7,["request_user_input"]]' + suffix,
    );
  });

  it("handles escaped keys/names and duplicate keys with last-value semantics", () => {
    const body = encode(
      '{"tools":[{"name":"keep"}],"too\\u006cs":[{"name":"request_\\u0075ser_input"}]}',
    );
    assert.deepEqual(
      JSON.parse(decode(sanitize(body, "/v1/responses"))).tools,
      [],
    );
    const shadowed = encode(
      '{"tools":[{"name":"request_user_input"}],"tools":null}',
    );
    assert.equal(sanitize(shadowed, "/v1/responses"), shadowed);
  });

  for (const text of [
    "{}",
    '{"tools":[]}',
    '{"tools":[{"name":"keep"}]}',
    "null",
    "{bad json",
    '{"tools":[{"name":"request_user_input"}],"input":[}',
    '{"tools":[{"name":"request_user_input"}]} trailing',
    '{"input":"bad\\q","tools":[{"name":"request_user_input"}]}',
  ]) {
    it("leaves unchanged payloads intact: " + text, () => {
      const body = encode(text);
      assert.equal(sanitize(body, "/v1/responses"), body);
    });
  }

  it("never decodes the large conversation when filtering tools", () => {
    const input = "x".repeat(4 * 1024 * 1024);
    const body = encode(
      JSON.stringify({
        input,
        tools: [{ name: "request_user_input" }, { name: "p1_system" }],
      }),
    );
    const spy = mock.method(TextDecoder.prototype, "decode");
    const result = sanitize(body, "/v1/responses");
    const largestDecoded = Math.max(
      ...spy.mock.calls.map(
        ({ arguments: [value] }) => (value as ArrayBufferView)?.byteLength ?? 0,
      ),
    );
    mock.restoreAll();
    assert.ok(largestDecoded < 1024);
    assert.deepEqual(JSON.parse(decode(result)), {
      input,
      tools: [{ name: "p1_system" }],
    });
  });

  it("leaves other endpoints and absent bodies alone", () => {
    const body = encode('{"tools":[{"name":"request_user_input"}]}');
    assert.equal(sanitize(body, "/v1/models"), body);
    assert.equal(sanitize(null, "/v1/responses"), null);
  });
});
