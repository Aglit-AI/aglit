export type AuthzMatrixWorker =
  | 'company-management-worker'
  | 'push-notification-management-worker'
  | 'remote-computer-worker'
  | 'spoof-management-worker'
  | 'user-management-worker'
  | 'workspace-management-worker';

export type AuthzMatrixMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export type AuthzMatrixEntry = {
  worker: AuthzMatrixWorker;
  method: AuthzMatrixMethod;
  path: string;
  authn: string;
  authz: string;
  coveredBy: string[];
};

export const AUTHZ_ROUTE_MATRIX: AuthzMatrixEntry[] = [
  {
    worker: 'company-management-worker',
    method: 'GET',
    path: '/me/roles',
    authn: 'Bearer token via requireAuth.',
    authz: 'Authenticated user only. Effective subject is resolved centrally by auth middleware.',
    coveredBy: ['company-management-worker.e2e.test.ts'],
  },
  {
    worker: 'company-management-worker',
    method: 'GET',
    path: '/members',
    authn: 'Bearer token via requireAuth.',
    authz: 'Requires company access. `allen@aglit.ai` is allowlisted; non-members are denied.',
    coveredBy: ['company-management-worker.e2e.test.ts'],
  },
  {
    worker: 'company-management-worker',
    method: 'GET',
    path: '/join-options',
    authn: 'Bearer token via requireAuth.',
    authz: 'Requires company access for the current auth-context subject.',
    coveredBy: ['company-management-worker.e2e.test.ts'],
  },
  {
    worker: 'company-management-worker',
    method: 'GET',
    path: '/join-requests',
    authn: 'Bearer token via requireAuth.',
    authz:
      'Requires company access. Members see their own requests; admins additionally see reviewable admin requests.',
    coveredBy: ['company-management-worker.e2e.test.ts'],
  },
  {
    worker: 'company-management-worker',
    method: 'GET',
    path: '/join-requests/pending',
    authn: 'Bearer token via requireAuth.',
    authz:
      'Requires company access plus review entitlement. `company_admin` can review company-wide, `organization_admin` within their organization and descendant teams, `team_admin` within their exact team, `allen@aglit.ai` is allowlisted.',
    coveredBy: ['company-management-worker.e2e.test.ts'],
  },
  {
    worker: 'company-management-worker',
    method: 'POST',
    path: '/join-requests',
    authn: 'Bearer token via requireAuth.',
    authz: 'Requires company access. Caller must not already belong to the requested scope.',
    coveredBy: ['company-management-worker.e2e.test.ts'],
  },
  {
    worker: 'company-management-worker',
    method: 'POST',
    path: '/join-requests/:requestId/approve',
    authn: 'Bearer token via requireAuth.',
    authz:
      'Requires review entitlement for the target request. `company_admin` can approve company-wide, `organization_admin` within their organization and descendant teams, `team_admin` within their exact team, `allen@aglit.ai` is allowlisted.',
    coveredBy: ['company-management-worker.e2e.test.ts'],
  },
  {
    worker: 'company-management-worker',
    method: 'POST',
    path: '/join-requests/:requestId/reject',
    authn: 'Bearer token via requireAuth.',
    authz: 'Same review hierarchy as join-request approval.',
    coveredBy: ['company-management-worker.e2e.test.ts'],
  },
  {
    worker: 'company-management-worker',
    method: 'POST',
    path: '/memberships',
    authn: 'Bearer token via requireAuth.',
    authz:
      'Membership writes are hierarchical: `company_admin` can manage within company, `organization_admin` can manage member/team_admin roles within their organization, `team_admin` can grant `member` within their exact team, `allen@aglit.ai` is allowlisted.',
    coveredBy: ['company-management-worker.e2e.test.ts'],
  },
  {
    worker: 'company-management-worker',
    method: 'POST',
    path: '/aglits/proposals',
    authn: 'Bearer token via requireAuth.',
    authz: 'Caller must already belong to the proposal scope.',
    coveredBy: ['company-management-worker.e2e.test.ts'],
  },
  {
    worker: 'company-management-worker',
    method: 'GET',
    path: '/aglits/proposals',
    authn: 'Bearer token via requireAuth.',
    authz: 'Visible to the proposer or to members/admins who belong to the proposal scope.',
    coveredBy: ['company-management-worker.e2e.test.ts'],
  },
  {
    worker: 'company-management-worker',
    method: 'POST',
    path: '/aglits/proposals/:proposalId/approve',
    authn: 'Bearer token via requireAuth.',
    authz:
      'Requires hierarchical approval role for the proposal scope. Proposer cannot self-approve. `company_admin` can approve company-wide, `organization_admin` within their organization and descendant teams, `team_admin` within their exact team.',
    coveredBy: ['company-management-worker.e2e.test.ts'],
  },
  {
    worker: 'company-management-worker',
    method: 'POST',
    path: '/aglits/proposals/:proposalId/reject',
    authn: 'Bearer token via requireAuth.',
    authz: 'Same hierarchical approval rules as proposal approval.',
    coveredBy: ['company-management-worker.e2e.test.ts'],
  },
  {
    worker: 'user-management-worker',
    method: 'GET',
    path: '/me',
    authn: 'Session cookie or bearer token via requireAuth.',
    authz: 'Authenticated user only. Effective subject is resolved centrally by auth middleware.',
    coveredBy: ['user-management-auth.e2e.test.ts'],
  },
  {
    worker: 'spoof-management-worker',
    method: 'GET',
    path: '/current',
    authn: 'Session cookie, Google bearer token, or spoof token via requireAuth.',
    authz: 'Returns spoof status for the current auth context.',
    coveredBy: ['spoof-management-worker.e2e.test.ts'],
  },
  {
    worker: 'spoof-management-worker',
    method: 'POST',
    path: '/current',
    authn: 'Session cookie or Google bearer token via requireAuth.',
    authz:
      'Only non-impersonating `allen@aglit.ai` may mint spoof tokens. Spoof-token callers are denied.',
    coveredBy: ['spoof-management-worker.e2e.test.ts'],
  },
  {
    worker: 'spoof-management-worker',
    method: 'DELETE',
    path: '/current',
    authn: 'Session cookie, Google bearer token, or spoof token via requireAuth.',
    authz: 'Revokes the presented spoof token when the caller is currently impersonating.',
    coveredBy: ['spoof-management-worker.e2e.test.ts'],
  },
  {
    worker: 'user-management-worker',
    method: 'GET',
    path: '/me/demo-eligibility',
    authn: 'Session cookie or bearer token via requireAuth.',
    authz:
      'Authenticated user only. Eligibility is derived from the caller email domain against the registered company allowlist.',
    coveredBy: ['user-management-auth.e2e.test.ts'],
  },
  {
    worker: 'user-management-worker',
    method: 'PUT',
    path: '/me',
    authn: 'Session cookie or bearer token via requireAuth.',
    authz: 'Authenticated user may update only their own user record.',
    coveredBy: ['user-management-auth.e2e.test.ts'],
  },
  {
    worker: 'user-management-worker',
    method: 'DELETE',
    path: '/me',
    authn: 'Session cookie or bearer token via requireAuth.',
    authz: 'Authenticated user may delete only their own account and associated resources.',
    coveredBy: ['user-management-auth.e2e.test.ts'],
  },
  {
    worker: 'user-management-worker',
    method: 'POST',
    path: '/me/delete-account',
    authn: 'Session cookie or bearer token via requireAuth.',
    authz: 'Authenticated user may delete only their own account and associated resources.',
    coveredBy: ['user-management-auth.e2e.test.ts'],
  },
  {
    worker: 'user-management-worker',
    method: 'POST',
    path: '/me/logout',
    authn: 'Session cookie or bearer token via requireAuth.',
    authz: 'Authenticated user may invalidate only their own current session.',
    coveredBy: ['user-management-auth.e2e.test.ts'],
  },
  {
    worker: 'user-management-worker',
    method: 'PUT',
    path: '/:userId/agents/:agentId',
    authn: 'Bearer token via requireAuth.',
    authz:
      'Owner-only. `:userId` must resolve to the authenticated user via `resolveRequestedUserId`.',
    coveredBy: ['authz-route-matrix.test.ts'],
  },
  {
    worker: 'user-management-worker',
    method: 'DELETE',
    path: '/:userId/agents/:agentId',
    authn: 'Bearer token via requireAuth.',
    authz:
      'Owner-only. `:userId` must resolve to the authenticated user via `resolveRequestedUserId`.',
    coveredBy: ['authz-route-matrix.test.ts'],
  },
  {
    worker: 'user-management-worker',
    method: 'PUT',
    path: '/:userId/agents/:agentId/info',
    authn: 'Bearer token via requireAuth.',
    authz:
      'Owner-only. `:userId` must resolve to the authenticated user via `resolveRequestedUserId`.',
    coveredBy: ['authz-route-matrix.test.ts'],
  },
  {
    worker: 'user-management-worker',
    method: 'PUT',
    path: '/:userId/agents/:agentId/picture',
    authn: 'Bearer token via requireAuth.',
    authz:
      'Owner-only. `:userId` must resolve to the authenticated user via `resolveRequestedUserId`.',
    coveredBy: ['authz-route-matrix.test.ts'],
  },
  {
    worker: 'user-management-worker',
    method: 'DELETE',
    path: '/:userId/agents/:agentId/info',
    authn: 'Bearer token via requireAuth.',
    authz:
      'Owner-only. `:userId` must resolve to the authenticated user via `resolveRequestedUserId`.',
    coveredBy: ['authz-route-matrix.test.ts'],
  },
  {
    worker: 'user-management-worker',
    method: 'POST',
    path: '/me/remote-access',
    authn: 'Bearer token via requireAuth.',
    authz:
      'Authenticated user may register only their own tunnel record, keyed by authenticated user id.',
    coveredBy: ['authz-route-matrix.test.ts'],
  },
  {
    worker: 'user-management-worker',
    method: 'DELETE',
    path: '/me/remote-access',
    authn: 'Bearer token via requireAuth.',
    authz:
      'Authenticated user may deregister only their own tunnel record, keyed by authenticated user id.',
    coveredBy: ['authz-route-matrix.test.ts'],
  },
  {
    worker: 'user-management-worker',
    method: 'GET',
    path: '/me/remote-access',
    authn: 'Bearer token via requireAuth.',
    authz:
      'Authenticated user may read only their own tunnel record, keyed by authenticated user id.',
    coveredBy: ['authz-route-matrix.test.ts'],
  },
  {
    worker: 'user-management-worker',
    method: 'POST',
    path: '/me/devices',
    authn: 'Bearer token via requireAuth.',
    authz: 'Authenticated user may register or update only devices under their own tunnel record.',
    coveredBy: ['authz-route-matrix.test.ts'],
  },
  {
    worker: 'user-management-worker',
    method: 'DELETE',
    path: '/me/devices/:deviceId',
    authn: 'Bearer token via requireAuth.',
    authz: 'Authenticated user may delete only devices under their own tunnel record.',
    coveredBy: ['authz-route-matrix.test.ts'],
  },
  {
    worker: 'user-management-worker',
    method: 'GET',
    path: '/me/devices',
    authn: 'Bearer token via requireAuth.',
    authz: 'Authenticated user may list only devices under their own tunnel record.',
    coveredBy: ['authz-route-matrix.test.ts'],
  },
  {
    worker: 'user-management-worker',
    method: 'POST',
    path: '/me/devices/scoped',
    authn: 'Bearer token via requireAuth.',
    authz:
      'Requires scoped admin access for the resolved subject, with `allen@aglit.ai` bypass preserved via auth context.',
    coveredBy: ['remote-access.test.ts'],
  },
  {
    worker: 'user-management-worker',
    method: 'GET',
    path: '/me/devices/scoped/scope',
    authn: 'Bearer token via requireAuth.',
    authz:
      'Requires scoped admin access for the resolved subject, with `allen@aglit.ai` bypass preserved via auth context.',
    coveredBy: ['remote-access.test.ts'],
  },
  {
    worker: 'user-management-worker',
    method: 'GET',
    path: '/me/devices/scoped/scope/registrations',
    authn: 'Bearer token via requireAuth.',
    authz:
      'Requires scoped admin access for the resolved subject, with `allen@aglit.ai` bypass preserved via auth context.',
    coveredBy: ['remote-access.test.ts'],
  },
  {
    worker: 'user-management-worker',
    method: 'POST',
    path: '/me/devices/scoped/scope',
    authn: 'Bearer token via requireAuth.',
    authz:
      'Requires scoped admin access for the resolved subject, with `allen@aglit.ai` bypass preserved via auth context.',
    coveredBy: ['remote-access.test.ts'],
  },
  {
    worker: 'user-management-worker',
    method: 'DELETE',
    path: '/me/devices/scoped',
    authn: 'Bearer token via requireAuth.',
    authz:
      'Requires scoped admin access for the resolved subject, with `allen@aglit.ai` bypass preserved via auth context.',
    coveredBy: ['remote-access.test.ts'],
  },
  {
    worker: 'user-management-worker',
    method: 'DELETE',
    path: '/me/devices/scoped/scope',
    authn: 'Bearer token via requireAuth.',
    authz:
      'Requires scoped admin access for the resolved subject, with `allen@aglit.ai` bypass preserved via auth context.',
    coveredBy: ['remote-access.test.ts'],
  },
  {
    worker: 'user-management-worker',
    method: 'GET',
    path: '/me/default-workspace',
    authn: 'Bearer token via requireAuth.',
    authz: 'Authenticated user may list only archives published under their own internal user id.',
    coveredBy: ['authz-route-matrix.test.ts'],
  },
  {
    worker: 'remote-computer-worker',
    method: 'GET',
    path: '/me/agents',
    authn: 'Bearer token via requireAuth.',
    authz:
      'Authenticated user may proxy only to their own registered tunnel record and selected enabled device.',
    coveredBy: ['authz-route-matrix.test.ts'],
  },
  {
    worker: 'remote-computer-worker',
    method: 'GET',
    path: '/me/chats',
    authn: 'Bearer token via requireAuth.',
    authz:
      'Authenticated user may proxy only to their own registered tunnel record and selected enabled device.',
    coveredBy: ['authz-route-matrix.test.ts'],
  },
  {
    worker: 'remote-computer-worker',
    method: 'GET',
    path: '/me/chats/search',
    authn: 'Bearer token via requireAuth.',
    authz:
      'Authenticated user may proxy only to their own registered tunnel record and selected enabled device.',
    coveredBy: ['authz-route-matrix.test.ts'],
  },
  {
    worker: 'remote-computer-worker',
    method: 'GET',
    path: '/me/chats/:sessionId',
    authn: 'Bearer token via requireAuth.',
    authz:
      'Authenticated user may proxy only to their own registered tunnel record and selected enabled device.',
    coveredBy: ['authz-route-matrix.test.ts'],
  },
  {
    worker: 'remote-computer-worker',
    method: 'GET',
    path: '/me/provider-settings',
    authn: 'Bearer token via requireAuth.',
    authz: 'Authenticated user may proxy only to their own registered tunnel record.',
    coveredBy: ['authz-route-matrix.test.ts'],
  },
  {
    worker: 'remote-computer-worker',
    method: 'PUT',
    path: '/me/provider-settings',
    authn: 'Bearer token via requireAuth.',
    authz: 'Authenticated user may proxy updates only to their own registered tunnel record.',
    coveredBy: ['authz-route-matrix.test.ts'],
  },
  {
    worker: 'remote-computer-worker',
    method: 'GET',
    path: '/me/provider-models',
    authn: 'Bearer token via requireAuth.',
    authz: 'Authenticated user may proxy only to their own registered tunnel record.',
    coveredBy: ['authz-route-matrix.test.ts'],
  },
  {
    worker: 'remote-computer-worker',
    method: 'GET',
    path: '/me/computer-metrics',
    authn: 'Bearer token via requireAuth.',
    authz: 'Authenticated user may proxy only to their own registered tunnel record.',
    coveredBy: ['authz-route-matrix.test.ts'],
  },
  {
    worker: 'push-notification-management-worker',
    method: 'POST',
    path: '/me/push/devices',
    authn: 'Session cookie or bearer token via requireAuth.',
    authz:
      'Authenticated user may register only push devices under their own user id; token collisions across users are rejected.',
    coveredBy: ['user-management-auth.e2e.test.ts'],
  },
  {
    worker: 'push-notification-management-worker',
    method: 'DELETE',
    path: '/me/push/devices/:deviceId',
    authn: 'Session cookie or bearer token via requireAuth.',
    authz: 'Authenticated user may delete only push devices stored under their own user id.',
    coveredBy: ['user-management-auth.e2e.test.ts'],
  },
  {
    worker: 'push-notification-management-worker',
    method: 'GET',
    path: '/me/push/devices',
    authn: 'Session cookie or bearer token via requireAuth.',
    authz: 'Authenticated user may list only push devices stored under their own user id.',
    coveredBy: ['user-management-auth.e2e.test.ts'],
  },
  {
    worker: 'push-notification-management-worker',
    method: 'POST',
    path: '/me/push/send',
    authn: 'Session cookie or bearer token via requireAuth.',
    authz: 'Authenticated user may send only to push devices stored under their own user id.',
    coveredBy: ['user-management-auth.e2e.test.ts'],
  },
  {
    worker: 'user-management-worker',
    method: 'GET',
    path: '/me/workspaces/company-allowlist',
    authn: 'Bearer token via requireAuth.',
    authz: '`allen@aglit.ai` only.',
    coveredBy: ['user-management-auth.e2e.test.ts'],
  },
  {
    worker: 'user-management-worker',
    method: 'POST',
    path: '/me/workspaces/company-allowlist',
    authn: 'Bearer token via requireAuth.',
    authz: '`allen@aglit.ai` only.',
    coveredBy: ['user-management-auth.e2e.test.ts'],
  },
  {
    worker: 'user-management-worker',
    method: 'GET',
    path: '/me/workspaces',
    authn: 'Bearer token via requireAuth.',
    authz:
      'Exact scoped read only. Company reads require exact company membership, organization reads exact organization membership, team reads exact team membership. `allen@aglit.ai` has read bypass.',
    coveredBy: ['user-management-auth.e2e.test.ts'],
  },
  {
    worker: 'user-management-worker',
    method: 'POST',
    path: '/me/workspaces',
    authn: 'Bearer token via requireAuth.',
    authz:
      'Scoped write requires exact admin role for the target Aglit scope: `company_admin` for company, `organization_admin` for organization, `team_admin` for team.',
    coveredBy: ['user-management-auth.e2e.test.ts'],
  },
  {
    worker: 'user-management-worker',
    method: 'PUT',
    path: '/me/workspaces/:workspaceId',
    authn: 'Bearer token via requireAuth.',
    authz: 'Same exact scoped admin requirement as reference creation.',
    coveredBy: ['user-management-auth.e2e.test.ts'],
  },
  {
    worker: 'user-management-worker',
    method: 'POST',
    path: '/me/workspaces/:workspaceId/refresh',
    authn: 'Bearer token via requireAuth.',
    authz: 'Same exact scoped admin requirement as reference creation.',
    coveredBy: ['user-management-auth.e2e.test.ts'],
  },
  {
    worker: 'user-management-worker',
    method: 'PUT',
    path: '/me/workspaces/:workspaceId/artifact',
    authn: 'Bearer token via requireAuth.',
    authz:
      'Same exact scoped admin requirement as reference creation. Upload also requires allow-listed company metadata where applicable.',
    coveredBy: ['user-management-auth.e2e.test.ts'],
  },
  {
    worker: 'user-management-worker',
    method: 'GET',
    path: '/me/workspaces/:workspaceId/artifact',
    authn: 'Bearer token via requireAuth.',
    authz:
      'Same exact scoped read requirement as reference listing, with `allen@aglit.ai` read bypass.',
    coveredBy: ['user-management-auth.e2e.test.ts'],
  },
  {
    worker: 'user-management-worker',
    method: 'GET',
    path: '/me/workspaces/:workspaceId/history',
    authn: 'Bearer token via requireAuth.',
    authz:
      'Same exact scoped read requirement as reference listing, with `allen@aglit.ai` read bypass.',
    coveredBy: ['user-management-auth.e2e.test.ts'],
  },
  {
    worker: 'user-management-worker',
    method: 'DELETE',
    path: '/me/workspaces/:workspaceId',
    authn: 'Bearer token via requireAuth.',
    authz: 'Same exact scoped admin requirement as reference creation.',
    coveredBy: ['user-management-auth.e2e.test.ts'],
  },
  {
    worker: 'workspace-management-worker',
    method: 'GET',
    path: '/me/workspaces',
    authn: 'Bearer token via requireAuth.',
    authz:
      'Effective reference resolution only for explicitly requested scopes the caller may read. Same exact scoped read rule as `/me/workspaces`, with `allen@aglit.ai` read bypass.',
    coveredBy: ['user-management-auth.e2e.test.ts'],
  },
];
