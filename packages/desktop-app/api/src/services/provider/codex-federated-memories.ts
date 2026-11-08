/** The native memory backend is shared with the mobile harness. */
export {
  createCodexNativeMemoryBackend, validateCodexMemorySearchQuery, validateCodexMemoryReadQuery,
} from '@aglit-ai/runtime-api/provider/codex-memory-backend';
export type {
  CodexMemoryPeer, CodexMemoryOwnerSnapshot, CodexMemorySearchMatch, CodexMemorySearchQuery,
  CodexMemoryReadQuery, CodexMemoryBackendAuthority,
} from '@aglit-ai/runtime-api/provider/codex-memory-backend';
