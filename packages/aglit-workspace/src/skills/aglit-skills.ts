export const AGLIT_SKILLS = [
  {
    id: 'aglit-company-triage',
    name: 'Aglit Company Triage',
    description:
      'Standard triage workflow for Aglit-managed Cloudflare, Reddit, release, and engineering operations.',
    kind: 'general',
    tags: ['Aglit', 'Operations', 'Managed'],
    content:
      'Use this skill to triage incoming operational requests and route to the correct managed Aglit agent or task.',
    actions: [
      {
        id: 'identify-domain',
        name: 'identify_domain',
        description:
          'Determine whether the request belongs to Cloudflare, Reddit, release, or engineering scope.',
        content:
          'Classify the request into one of: cloudflare-security, reddit-moderation, desktop-app-release, engineering-implementation.',
        tags: ['triage', 'classification'],
      },
      {
        id: 'route-resource',
        name: 'route_resource',
        description: 'Route the request to a managed agent/task from this Aglit package.',
        content:
          'Prefer managed package resources. If task exists for the request, route to task first; otherwise route to managed agent.',
        tags: ['routing', 'managed-resources'],
      },
    ],
    agentIds: ['root-agent'],
  },
] as const;
