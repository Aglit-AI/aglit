# Tool preview translation protocol

Status: proposed v1 contract; runtime implementation is separate.

A preview answers three questions: **What was requested? What came back? What does the evidence show?** The screenshot supplements the response; it never replaces the command or returned value.

## Data flow and ownership

```mermaid
flowchart LR
  Call[Admitted call] --> Adapter[Backend typed translator]
  Result[Original result or error] --> Adapter
  Proof[Owned saved evidence] --> Adapter
  Adapter --> Policy[Existing redaction and asset scope]
  Policy --> Receipt[Canonical tool receipt]
  Receipt --> UI[Shared Request / Response renderer]
```

Extend the existing `ToolPresentation` and canonical receipt with a versioned preview projection. Do not add a parallel preview store, execution queue, permission layer or cloud state. Backend adapters select labels and body types. Web, mobile, timeline, approval and detail surfaces consume one model; density changes layout, not meaning.

Translation is deterministic and does not call an LLM, execute code, retry an action, grant approval or certify a business outcome. Model-written reasons remain optional intent, never the result.

## Proposed contract

This illustrative internal TypeScript shape must become part of the existing generated presentation/receipt schema when implemented. It is not a new manually maintained API. External tool parameters retain their schema-defined spelling.

```ts
type Recorded<T> =
  | { state: 'recorded'; value: T; completeness: 'complete' | 'truncated' | 'redacted' }
  | { state: 'unavailable'; reason: 'not-recorded' | 'withheld' | 'unsupported' };

type ToolPreviewV1 = {
  version: 1;
  executionId: string;
  parentExecutionId?: string;
  revision: number;
  action: {
    label: string;
    operation: string;
    target?: { label: string };
  };
  request: {
    arguments: Recorded<unknown>;
    code?: Recorded<{ language: string; text: string }>;
  };
  response: {
    state: 'pending' | 'returned' | 'failed' | 'cancelled' | 'unknown';
    result: Recorded<
      | { kind: 'value'; value: unknown }
      | { kind: 'acknowledgement' }
      | { kind: 'no-return-value' }
    >;
    error?: { message: string; code?: string };
  };
  evidence: Array<{
    kind: 'image';
    assetUri: string;
    capturedAt: string;
    relation: 'before' | 'at-completion' | 'later';
    caption: string;
  }>;
};
```

Reuse original execution, parent, target and asset identities; display labels grant no authority. Recorded request fields come from the original permitted arguments. Keep source-field pointers internally when separating code from options. Preserve `false`, `0`, `null`, empty strings and empty collections. `undefined` is no return value. An acknowledgement-only command returning `{}` is an acknowledgement, not a fabricated useful result. Truncation is visibly marked and must not masquerade as complete JSON. Larger retained content may use an existing authorized artifact reference, never an unredacted download fallback.

## Translation registry

Use one backend registry and one typed compatibility adapter for legacy receipts. Do not scatter provider/tool-name inference through renderers. Match the actual operation and parameter shape, not the reason or screenshot contents.

| Actual operation | Label | Request | Response |
| --- | --- | --- | --- |
| CDP `Runtime.evaluate` | Run JavaScript | Expression as code, other options as arguments | JS return value, no return value or exception |
| CDP `Runtime.callFunctionOn` | Call JavaScript function | Function and permitted call arguments | JS return value or exception |
| CDP `Input.dispatchMouseEvent` | Mouse down/up, move or scroll by exact event type; otherwise Send mouse event | Coordinates, type, button, deltas | Acknowledgement or error |
| CDP `Input.insertText` | Type text | Permitted ordinary text; protected input withheld | Acknowledgement or error |
| CDP `Page.navigate` | Open page | Sanitized URL and options | Returned navigation data or error |
| CDP `Page.captureScreenshot` | Capture screenshot | Capture options | Image artifact, no inline base64 |
| CDP `Page.close` / native `closeTab` | Close tab | Exact audited target | Acknowledgement or error |
| Unknown CDP method | Execute browser command | Method and permitted original args | Permitted actual result or error |
| File, terminal, API or native app action | Existing backend action label | Typed args, code or command | Actual data/artifact/error through shared specialized bodies |

Use a specific label such as “Read page title” only when a reviewed adapter recognizes the exact operation. Otherwise say “Run JavaScript” and show the code. Do not infer intent by interpreting arbitrary code.

A low-level mouse-down receipt does not by itself mean a complete click. Use Click only for an audited higher-level click or an explicitly correlated event pair. For JS remote objects without a by-value result, display the recorded type/description as a remote reference; do not mislabel it as no return value. Preserve CDP `unserializableValue` forms such as NaN, Infinity and bigint as typed display values. Do not fetch object properties or rerun code solely to populate a preview.

Transport success and operation success are distinct. CDP may return normally with `exceptionDetails`; that is a JavaScript operation error. A click acknowledgement proves dispatch only, not a purchase, save or navigation. An uncertain timeout stays unknown even when a later screenshot exists. Never replay an action to improve its preview.

## Example: page-title evaluation

Illustrative raw request, not a reconstruction of the historical screenshot:

```json
{
  "method": "Runtime.evaluate",
  "commandParams": {
    "expression": "document.title",
    "returnByValue": true,
    "awaitPromise": true
  }
}
```

Original response:

```json
{
  "result": { "type": "string", "value": "Aglit Docs | Aglit AI" }
}
```

Request tab:

```text
Run JavaScript
Target: Aglit Docs | Aglit AI
Method: Runtime.evaluate

JavaScript
  document.title

Options
  returnByValue: true
  awaitPromise: true
```

Response tab:

```text
Returned value
  "Aglit Docs | Aglit AI"

Page at completion
  [original saved screenshot, when available]
```

Do not repeat the expression in Options. The existing raw/details view can expose the complete permitted request. Request has no screenshot unless explicitly relevant before-action evidence exists. Avoid Completed decoration, nested outlines, repeated reasons and empty image placeholders.

For a mouse-wheel command with `deltaY: 180`, Request says Scroll and shows the args; an acknowledgement renders “Input dispatched.” Do not say “Scrolled 180px”: a boundary or page handler may prevent movement. A returned `false` displays `false`, not Failed. A value-less evaluation says “No return value.”

## Capture, redaction and evidence

Normalize at the admitted backend boundary while the actual call/result still exist. Today's `recordOpenAutomationNativeCall` reduces args to `arguments_sha256` and commonly substitutes the tool reason for returned data. A renderer alone cannot recover it. Persist the permitted request/result projection in the canonical receipt; preserve the hash for integrity and correlation, not readability.

Apply existing credential, sensitive-data and protected-input handling before persistence, logs, events, notifications or previews. Preserve safe code/args where allowed. Never duplicate passwords, PINs, verification codes, auth headers, cookies, private keys, protected input or image binaries. Code and returned values can contain secrets too. Use typed adapters and existing sensitive/taint metadata; key-name filtering alone is insufficient. Withheld fields say “Hidden for sensitive input.” This protocol grants no new retention or access permissions.

Render all strings as inert text; never evaluate code or inject untrusted HTML. Resolve saved assets under the original employee/session/device/target scope. A current live stream cannot replace historical evidence. Evidence timing is explicit: “Page before action,” “Page at completion,” or “Page captured later.” A screenshot does not establish that the command succeeded or caused everything visible in the frame. Omit absent images, keeping actual result data or a missing-result notice.

## Lifecycle and compatibility

Keep stable action keys from the original execution ID and audited parent/invocation relationship. Revisions update the same action. Request fields remain stable after dispatch; evidence may arrive later. Compact history hydration must not drop observed siblings or erase richer fields just because a summary omits them. Explicit redaction/tombstones do remove the affected content everywhere. Preserve selected pills and horizontal scroll through updates.

Legacy hash-only Request: “Command details were not recorded.” Legacy missing-result Response: “Return value was not recorded,” with any original saved screenshot below it. Never promote a reason into a result, borrow another action's code/image, parse an enclosing cell to invent the exact child command, or rerun anything. Parent JavaScript may remain separately inspectable as parent context only.

Unknown versions use the existing sanitized receipt/details fallback plus an unsupported-preview notice, never default success. Approval previews render admitted pending requests and preserve existing approval controls; they do not invent finished responses.

## Implementation and acceptance

1. Extend the generated presentation/receipt contract, including missing-data, completeness and merge semantics. Regenerate shared types/clients. Add no parallel storage or HTTP routes.
2. Project permitted original args/results at `recordOpenAutomationNativeCall` and related admitted boundaries before hash/summary reduction. Start with evaluate, input, navigation, capture and close; retain a safe generic adapter for unknown methods.
3. Use shared Request/Response/evidence primitives in `FormattedToolRequestAndResponse` and `NativeActionPreview`. Preserve original image expansion, asset authorization, readable backend labels and the single horizontal action strip.
4. Exercise actual authenticated Dev calls: JS string/false/null/no-return, JS exception, input acknowledgement, uncertain timeout, unknown method, missing image and legacy hash-only history. Check protected-input withholding before saving and no binary/base64 receipt duplication.
5. At about 390px, inspect both tabs, delayed evidence/hydration, stable selected pills, one-line mouse/trackpad scrolling and original saved image ownership. Use focused compile checks and real product checks, no automated test runners/formatters. Attach source-linked before/after product proof. Any authorized Staging rollout uses registered package Pipelines.

This document defines the protocol. Runtime implementation and the live acceptance checks above remain subsequent work; existing screenshots do not prove this contract is implemented.

## Source anchors

- `packages/types/src/session-chat-types.ts`: backend-owned ToolPresentation.
- `packages/desktop-app/api/src/services/provider/adapters/codex-native-control-mirror.ts`: native receipt writer and current hash-only args.
- `packages/desktop-app/api/src/services/core/open-browser-use-worker.ts`: actual CDP dispatch and JS exception handling.
- `packages/runtime-ui/src/components/chat/tool-previews/NativeActionPreview.tsx`: current native body.
- `packages/runtime-ui/src/components/chat/FormattedToolRequestAndResponse.tsx`: shared preview dispatch.
- [Architecture guidance](../../skills/aglit-product-architecture/references/guidance.md).
