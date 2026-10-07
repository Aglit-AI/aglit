import assert from 'node:assert/strict';

import { ROOT_AGENT, ROOT_AGENT_TOOLS } from './root-agent';

const toolIds = new Set<string>((ROOT_AGENT.toolIds ?? []) as string[]);

test('root configuration retains reviewable artifacts and expected tools', () => {
  assert.ok(ROOT_AGENT.designArtifacts?.some(artifact => artifact.kind === 'document'));
  assert.ok(ROOT_AGENT.designArtifacts?.some(artifact => artifact.kind === 'diagram'));
  assert.ok(
    ROOT_AGENT.designArtifacts?.every(
      artifact => Boolean(artifact.url?.trim()) || Boolean(artifact.content?.trim())
    )
  );
  assert.ok(ROOT_AGENT_TOOLS.includes('custom_web_google_sheets'));
  assert.ok(ROOT_AGENT_TOOLS.includes('custom_web_google_docs'));
  assert.equal(toolIds.has('p1_approvals'), false);
});
