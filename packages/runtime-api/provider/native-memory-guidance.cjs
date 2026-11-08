'use strict';

const MEMORY_GUIDELINES =
  'Memory is optional and should only be updated when it changed. Prefer additive globalMemoryUpdates (create/update/delete by id); use memories full-rewrite only as legacy fallback. Keep total global memory <=5KB and store reusable context only.';
const MEMORY_GUIDELINES_COMPACT =
  'Memory optional; update only when changed. Prefer globalMemoryUpdates patch ops; keep <=5KB.';
const ENTITY_MEMORY_GUIDELINES = `
Entity Memories: Store app/site-specific learnings in appSpecificMemories or websiteSpecificMemories (not global memories).
Use p1_memory for app/site memory updates: appSpecificMemories: [{ appId, memories: [{ content }] }], websiteSpecificMemories: [{ urlKey, memories: [{ content }] }].
To update: add "id". To delete: add "id" and "delete": true.
`;
const NATIVE_MEMORY_GUIDANCE='Native memories: Use memories.search and memories.read to retrieve reusable context; memories.list lists local notes. When the user asks you to remember something, use memories.add_ad_hoc_note. Codex also learns from eligible idle conversations through its native memory workflow.';
/** Remove only code-owned legacy update instructions; preserve stored facts. */
function nativeMemoryInstructions(prompt) {
  if (typeof prompt !== 'string') return prompt;
  let result=prompt;
  for(const fragment of ['Memory Guidelines:\n'+MEMORY_GUIDELINES,
    'Memory Guidelines:\n'+MEMORY_GUIDELINES_COMPACT,ENTITY_MEMORY_GUIDELINES,ENTITY_MEMORY_GUIDELINES.trim(),
    '\n- Memory updates are optional. Only include them when memory changed; prefer `globalMemoryUpdates` patch operations over full `memories` rewrites.',
    '\n\n(More memories available; use p1_memory to retrieve or update them.)']) {
    result=result.split(fragment).join('');
  }
  return result.includes(NATIVE_MEMORY_GUIDANCE)?result:result+'\n\n'+NATIVE_MEMORY_GUIDANCE;
}
module.exports={MEMORY_GUIDELINES,MEMORY_GUIDELINES_COMPACT,ENTITY_MEMORY_GUIDELINES,nativeMemoryInstructions};
