# Employee identity during remote bootstrap

Authenticated remote context resolves presentation metadata from the managed workspace agent matching `resolvedEmployeeId`. The workspace primary assistant is a fallback only when its explicit agent ID matches that resolved identity. Missing metadata for another employee must not borrow the manager's name, description, or example phrases.

The shared web/mobile bootstrap applies the same rule to the document title. A resolved employee name can stand alone when its description is unavailable; unresolved identity uses the generic Aglit title. Device and workspace identifiers remain routing context, and profile resolution happens inside the existing authenticated route flow.

Behavioral regression coverage lives in `remote-access-public-auth.test.ts` and `remoteEmployeeDocumentTitle.unit.test.ts`. Actual product validation must also cover existing chat navigation, employee selection, metadata refresh, and stream release. Passing those tests alone does not establish that product gate.

Existing chat history reads prefer the authenticated resolved agent for the matching device and workspace and pass the route device explicitly. Persisted conversation speaker names take precedence over cached employee overlays in the merged timeline.

Changing the selected route clears its previous employee context. A later auth response scoped to a different participant device or workspace is ignored and cannot erase the selected route's valid context.

The authenticated worker aligns duplicate resolved presentation fields with the verified employee profile for both runtime `deviceId` and bootstrap `selectedDeviceId` responses. Conflicting device fields do not qualify for alignment.

Native employee tool results retain the source agent/session/device/workspace. Persisted JSON text is decoded as structured tool output before presentation-only metadata is considered. Scoped ANSI assets remain terminal transcripts when query parameters are appended; completed terminal details can show the recorded result when no visual after-frame exists. Partial computer metrics show available core counts and memory totals while unavailable measurements remain unknown.
