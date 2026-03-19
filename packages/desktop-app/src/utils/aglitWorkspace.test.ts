/// <reference types="jest" />

import {
  buildManagedSourceStableKey,
  resolveManagedAgentSource,
  resolveManagedTaskSource,
} from './aglitWorkspace';

describe('aglitWorkspace managed source identity', () => {
  it('uses originalId from managed task metadata for stable dedupe', () => {
    const source = resolveManagedTaskSource({
      id: 'import6ce4fd8b7a_meridian-smoke-test-on-demand',
      managedSource: {
        referenceId: 'aglref_6ce4fd8b7ad2',
        resourceType: 'task',
        originalId: 'meridian-smoke-test-on-demand',
        resourceId: 'import6ce4fd8b7a_meridian-smoke-test-on-demand',
      },
    });

    expect(source?.originalId).toBe('meridian-smoke-test-on-demand');
    expect(buildManagedSourceStableKey(source, 'fallback-task')).toBe(
      'aglref_6ce4fd8b7ad2:task:meridian-smoke-test-on-demand'
    );
  });

  it('parses originalId from managedSourceUrl when metadata fields are sparse', () => {
    const source = resolveManagedTaskSource({
      id: 'importoldprefix_meridian-smoke-test-on-demand',
      managedSourceUrl:
        'aglit-ai://aglits/aglref_6ce4fd8b7ad2?referenceId=aglref_6ce4fd8b7ad2&slug=meridian-ai-aglit&resourceType=task&resourceId=importoldprefix_meridian-smoke-test-on-demand&originalId=meridian-smoke-test-on-demand',
    });

    expect(source).toMatchObject({
      referenceId: 'aglref_6ce4fd8b7ad2',
      slug: 'meridian-ai-aglit',
      resourceType: 'task',
      originalId: 'meridian-smoke-test-on-demand',
      resourceId: 'importoldprefix_meridian-smoke-test-on-demand',
    });
    expect(buildManagedSourceStableKey(source, 'fallback-task')).toBe(
      'slug=meridian-ai-aglit|company=|organization=|team=:task:meridian-smoke-test-on-demand'
    );
  });

  it('parses originalId from agent managedSourceUrl for stable agent identity', () => {
    const source = resolveManagedAgentSource({
      id: 'importnewprefix_meridian-lucas',
      name: 'Lucas (Meridian)',
      managedSource: {
        referenceId: 'aglref_6ce4fd8b7ad2',
        sourceUrl:
          'aglit-ai://aglits/aglref_6ce4fd8b7ad2?referenceId=aglref_6ce4fd8b7ad2&slug=meridian-ai-aglit&resourceType=agent&resourceId=importnewprefix_meridian-lucas&originalId=meridian-lucas',
      },
    } as any);

    expect(source?.originalId).toBe('meridian-lucas');
    expect(buildManagedSourceStableKey(source, 'fallback-agent')).toBe(
      'slug=meridian-ai-aglit|company=|organization=|team=:agent:meridian-lucas'
    );
  });

  it('uses importSource.agentId as originalId for imported package agents', () => {
    const source = resolveManagedAgentSource(
      {
        id: 'importcf676e1914_aglit-lucas-agent',
        name: 'Lucas (Aglit)',
        importSource: {
          agentId: 'aglit-lucas-agent',
          importedAt: '2026-03-06T00:00:00.000Z',
          sourceUrl: 'package:@aglit-ai/aglit-workspace',
        },
      } as any,
      {
        referencesBySlug: new Map([
          [
            'aglit-workspace',
            {
              id: 'aglref_cf676e1914e9',
              slug: 'aglit-workspace',
              companyId: 'aglit.ai',
            },
          ],
        ]),
      }
    );

    expect(source).toMatchObject({
      referenceId: 'aglref_cf676e1914e9',
      slug: 'aglit-workspace',
      resourceType: 'agent',
      originalId: 'aglit-lucas-agent',
      resourceId: 'importcf676e1914_aglit-lucas-agent',
    });
    expect(buildManagedSourceStableKey(source, 'fallback-agent')).toBe(
      'slug=aglit-workspace|company=aglit.ai|organization=|team=:agent:aglit-lucas-agent'
    );
  });
});
