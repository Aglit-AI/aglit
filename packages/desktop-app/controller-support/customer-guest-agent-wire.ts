import protobuf from 'protobufjs';
import transport from '../../host-app/electron/customer-tart-bootstrap-transport.schema.json';

// Private fixed-protocol framing only. Callers retain separate closed command
// contracts, native transport admission and the irreversible RPC boundary.
const wire=transport.$defs.wire;
const root = protobuf.Root.fromJSON({ nested: {
  IOChunk: { fields: { data: { type: 'bytes', id: 1 } } },
  Command: { fields: { name: { type: 'string', id: 1 }, args: { rule: 'repeated', type: 'string', id: 2 },
    interactive: { type: 'bool', id: 3 }, tty: { type: 'bool', id: 4 } } },
  Exit: { fields: { code: { type: 'int32', id: 1 } } },
  Started: { fields: { execId: { type: 'string', id: 1 } } },
  ExecRequest: { fields: { command: { type: 'Command', id: 1 }, standardInput: { type: 'IOChunk', id: 2 } } },
  ExecResponse: { oneofs: { type: { oneof: ['exit', 'standardOutput', 'standardError', 'started'] } },
    fields: { exit: { type: 'Exit', id: 1 }, standardOutput: { type: 'IOChunk', id: 2 },
      standardError: { type: 'IOChunk', id: 3 }, started: { type: 'Started', id: 4 } } },
} });
const requests = root.lookupType('ExecRequest'); const responses = root.lookupType('ExecResponse');
const failed=()=>Error('Private native mini computer bootstrap did not complete');
export function frame(value: object): Buffer {
  const encoded = requests.encode(value).finish();
  if (encoded.length > wire.maximumFrameBytes) throw failed();
  const result = Buffer.alloc(5 + encoded.length); result.writeUInt32BE(encoded.length, 1); result.set(encoded, 5); encoded.fill(0);
  return result;
}
/** Reject unknown/duplicate response variants before protobufjs can skip or replace them. */
export function closedResponse(bytes: Buffer): protobuf.Message & { type?: string; exit?: { code?: number };
  standardOutput?: { data?: Uint8Array }; standardError?: { data?: Uint8Array }; started?: { execId?: string } } {
  const reader = protobuf.Reader.create(bytes); const tag = reader.uint32(); const field = tag >>> 3;
  if ((tag & 7) !== 2 || field < 1 || field > 4) throw failed();
  const payload = reader.bytes(); if (reader.pos !== reader.len) throw failed();
  const child = protobuf.Reader.create(payload);
  if (child.pos < child.len) {
    const inner = child.uint32(); if (inner !== (field === 1 ? 8 : 10)) throw failed();
    if (field === 1) child.int32(); else child.bytes();
    if (child.pos !== child.len) throw failed();
  }
  return responses.decode(bytes) as ReturnType<typeof closedResponse>;
}
