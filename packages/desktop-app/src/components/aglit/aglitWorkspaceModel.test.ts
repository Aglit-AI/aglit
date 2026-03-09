/// <reference types="jest" />

import {
  createReferenceWorkspaces,
  getPreferredInitialAglitWorkspaceId,
} from './aglitWorkspaceModel';

describe('aglitWorkspaceModel primary assistant resolution', () => {
  it('resolves an imported scoped assistant from primaryAssistantAgentId originalId', () => {
    const reference = {
      id: 'aglref_cf676e1914e9',
      slug: 'aglit-aglit',
      displayName: 'Aglit',
      companyId: 'aglit.ai',
      companyName: 'Aglit AI',
      primaryAssistantAgentId: 'aglit-lucas-agent',
      primaryAssistantName: 'Lucas (Aglit)',
    };

    const agents = [
      {
        id: 'importcf676e1914_aglit-cloudflare-security-agent',
        name: 'Ethan',
        managedSource: {
          referenceId: 'aglref_cf676e1914e9',
          resourceType: 'agent',
          originalId: 'aglit-cloudflare-security-agent',
          resourceId: 'importcf676e1914_aglit-cloudflare-security-agent',
        },
      },
      {
        id: 'importcf676e1914_aglit-lucas-agent',
        name: 'Lucas (Aglit)',
        shortDescription: 'Aglit engineering assistant.',
        managedSource: {
          referenceId: 'aglref_cf676e1914e9',
          resourceType: 'agent',
          originalId: 'aglit-lucas-agent',
          resourceId: 'importcf676e1914_aglit-lucas-agent',
        },
      },
    ] as any;

    const [workspace] = createReferenceWorkspaces([reference], agents, null);

    expect(workspace.primaryAssistantAgentId).toBe('importcf676e1914_aglit-lucas-agent');
    expect(workspace.primaryAssistantName).toBe('Lucas (Aglit)');
    expect(workspace.label).toBe('Aglit AI');
  });

  it('prefers a matching company workspace for the authenticated user', () => {
    const workspaces = createReferenceWorkspaces(
      [
        {
          id: 'company-ref',
          slug: 'handshake-aglit',
          displayName: 'Joinhandshake',
          companyId: 'joinhandshake.com',
          companyName: 'Handshake',
        },
      ],
      [],
      null
    );

    const preferredId = getPreferredInitialAglitWorkspaceId(workspaces, {
      companyId: 'joinhandshake.com',
    });

    expect(preferredId).toBe('company-ref');
    expect(workspaces[0]?.label).toBe('Handshake');
  });

  it('prefers a more specific organization workspace before the company workspace', () => {
    const workspaces = createReferenceWorkspaces(
      [
        {
          id: 'company-ref',
          slug: 'handshake-aglit',
          displayName: 'Joinhandshake',
          companyId: 'joinhandshake.com',
          companyName: 'Handshake',
        },
        {
          id: 'org-ref',
          slug: 'handshake-aglit',
          displayName: 'Joinhandshake Recruiting',
          companyId: 'joinhandshake.com',
          companyName: 'Handshake',
          organizationId: 'recruiting',
          organizationName: 'Recruiting',
          scopeType: 'organization',
        },
      ],
      [],
      null
    );

    const preferredId = getPreferredInitialAglitWorkspaceId(workspaces, {
      companyId: 'joinhandshake.com',
      organizationId: 'recruiting',
    });

    expect(preferredId).toBe('org-ref');
    expect(workspaces.find(workspace => workspace.id === 'org-ref')?.label).toBe(
      'Handshake > Recruiting'
    );
  });
});
