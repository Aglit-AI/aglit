// Keep the authenticated model payload as bytes, once. A cloned request creates
// a second stream queue; Hono's body cache otherwise pins it for the whole SSE response.
const authenticatedBodies = new WeakMap<Request, ArrayBuffer>();

export const readAuthenticatedModelBody = async (
  request: Request,
): Promise<ArrayBuffer> => {
  const body = await request.arrayBuffer();
  authenticatedBodies.set(request, body);
  return body;
};

export const takeModelBody = async (request: Request): Promise<ArrayBuffer> => {
  const body = authenticatedBodies.get(request);
  authenticatedBodies.delete(request);
  return body ?? request.arrayBuffer();
};

// Walk JSON bytes without decoding/allocating the conversation, tool outputs or
// inline images. Only the top-level tools value is materialized for compatibility.
const decoder = new TextDecoder();
const whitespace = (byte: number) =>
  byte === 32 || byte === 9 || byte === 10 || byte === 13;

const findToolsRange = (bytes: Uint8Array): [number, number] | null => {
  let offset = 0;
  let tools: [number, number] | null = null;
  const fail = (): never => {
    throw new Error("Invalid JSON");
  };
  const space = () => {
    while (whitespace(bytes[offset])) offset += 1;
  };
  const string = () => {
    if (bytes[offset++] !== 34) fail();
    while (offset < bytes.length) {
      const byte = bytes[offset++];
      if (byte === 34) return;
      if (byte < 32) fail();
      if (byte !== 92) continue;
      const escape = bytes[offset++];
      if (escape === 117) {
        for (let i = 0; i < 4; i += 1) {
          const hex = bytes[offset++];
          if (
            !(
              (hex >= 48 && hex <= 57) ||
              (hex >= 65 && hex <= 70) ||
              (hex >= 97 && hex <= 102)
            )
          )
            fail();
        }
      } else if (![34, 92, 47, 98, 102, 110, 114, 116].includes(escape)) fail();
    }
    fail();
  };
  const value = (depth: number): void => {
    if (depth > 128) fail();
    space();
    const byte = bytes[offset];
    if (byte === 34) return string();
    if (byte === 123 || byte === 91) {
      const object = byte === 123;
      const end = object ? 125 : 93;
      offset += 1;
      space();
      if (bytes[offset] === end) {
        offset += 1;
        return;
      }
      while (offset < bytes.length) {
        let key: string | null = null;
        if (object) {
          space();
          const keyStart = offset;
          string();
          if (depth === 0 && offset - keyStart <= 64) {
            key = JSON.parse(decoder.decode(bytes.subarray(keyStart, offset)));
          }
          space();
          if (bytes[offset++] !== 58) fail();
        }
        space();
        const start = offset;
        value(depth + 1);
        if (depth === 0 && key === "tools") tools = [start, offset];
        space();
        const delimiter = bytes[offset++];
        if (delimiter === end) return;
        if (delimiter !== 44) fail();
      }
      fail();
    }
    const start = offset;
    while (
      offset < bytes.length &&
      !whitespace(bytes[offset]) &&
      ![44, 93, 125].includes(bytes[offset])
    )
      offset += 1;
    if (offset - start > 128) fail();
    const token = decoder.decode(bytes.subarray(start, offset));
    if (
      !/^(?:null|true|false|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)$/.test(
        token,
      )
    )
      fail();
  };
  space();
  if (bytes[offset] !== 123) return null;
  value(0);
  space();
  if (offset !== bytes.length) fail();
  return tools;
};

export const removeUnsupportedInteractiveModelTools = (
  requestBody: ArrayBuffer | null,
  proxyPath: string,
): ArrayBuffer | null => {
  if (!requestBody || !proxyPath.startsWith("/v1/responses"))
    return requestBody;
  try {
    const bytes = new Uint8Array(requestBody);
    const range = findToolsRange(bytes);
    if (!range || bytes[range[0]] !== 91) return requestBody;
    const tools = JSON.parse(
      decoder.decode(bytes.subarray(range[0], range[1])),
    ) as unknown[];
    const filtered = tools.filter(
      (tool) =>
        !tool ||
        typeof tool !== "object" ||
        Array.isArray(tool) ||
        (tool as Record<string, unknown>).name !== "request_user_input",
    );
    if (filtered.length === tools.length) return requestBody;
    const replacement = new TextEncoder().encode(JSON.stringify(filtered));
    const result = new Uint8Array(
      bytes.length - (range[1] - range[0]) + replacement.length,
    );
    result.set(bytes.subarray(0, range[0]));
    result.set(replacement, range[0]);
    result.set(bytes.subarray(range[1]), range[0] + replacement.length);
    return result.buffer;
  } catch {
    return requestBody;
  }
};
