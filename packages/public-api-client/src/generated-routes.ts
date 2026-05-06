import type { components } from '@aglit-ai/types/generated/public-api-types';

export interface GeneratedPublicApiRoutes {
  '/companies/join-options': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/companies/join-requests': {
    input: {} | {};
    output: components['schemas']['GenericObject'] | components['schemas']['GenericObject'];
  };
  '/companies/join-requests/:requestId/approve': {
    input: {
      requestId: string;
    };
    output: components['schemas']['GenericObject'];
  };
  '/companies/join-requests/:requestId/reject': {
    input: {
      requestId: string;
    };
    output: components['schemas']['GenericObject'];
  };
  '/companies/join-requests/pending': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/companies/me/roles': {
    input: {};
    output: components['schemas']['PublicApiCompanyRolesResponse'];
  };
  '/companies/members': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/demo-requests': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/spoof/current': {
    input: {} | {} | components['schemas']['PublicApiSpoofTokenRequest'];
    output:
      | components['schemas']['PublicApiSpoofTokenResponse']
      | components['schemas']['PublicApiSpoofTokenResponse']
      | components['schemas']['PublicApiSpoofTokenResponse'];
  };
  '/subscriptions/cancel': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/subscriptions/checkout': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/subscriptions/receipts': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/subscriptions/status': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/subscriptions/upgrade': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/users/:userId/agents/:agentId': {
    input:
      | {
          userId: string;
          agentId: string;
        }
      | {
          userId: string;
          agentId: string;
        }
      | {
          userId: string;
          agentId: string;
        };
    output:
      | components['schemas']['GenericObject']
      | components['schemas']['GenericObject']
      | components['schemas']['GenericObject'];
  };
  '/users/:userId/agents/:agentId/info': {
    input:
      | {
          userId: string;
          agentId: string;
        }
      | {
          userId: string;
          agentId: string;
        }
      | {
          userId: string;
          agentId: string;
        };
    output:
      | components['schemas']['GenericObject']
      | components['schemas']['GenericObject']
      | components['schemas']['GenericObject'];
  };
  '/users/:userId/agents/:agentId/picture': {
    input:
      | {
          userId: string;
          agentId: string;
        }
      | {
          userId: string;
          agentId: string;
        };
    output: components['schemas']['GenericObject'] | components['schemas']['GenericObject'];
  };
  '/users/create-with-oauth': {
    input: components['schemas']['PublicApiCreateUserWithOAuthRequest'];
    output: components['schemas']['PublicApiCreateUserWithOAuthResponse'];
  };
  '/users/me': {
    input: {} | {} | {};
    output:
      | components['schemas']['GenericObject']
      | components['schemas']['PublicApiUserResponse']
      | components['schemas']['GenericObject'];
  };
  '/users/me/agents': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/users/me/agents/:agentId/tools/execute': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/users/me/chats': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/users/me/chats/search': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/users/me/computer-metrics': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/users/me/delete-account': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/users/me/demo-eligibility': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/users/me/devices': {
    input: {} | {};
    output: components['schemas']['GenericObject'] | components['schemas']['GenericObject'];
  };
  '/users/me/devices/:deviceId': {
    input: {
      deviceId: string;
    };
    output: components['schemas']['GenericObject'];
  };
  '/users/me/devices/scoped': {
    input: {} | {};
    output: components['schemas']['GenericObject'] | components['schemas']['GenericObject'];
  };
  '/users/me/devices/scoped/scope': {
    input: {} | {} | {};
    output:
      | components['schemas']['GenericObject']
      | components['schemas']['GenericObject']
      | components['schemas']['GenericObject'];
  };
  '/users/me/devices/scoped/scope/registrations': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/users/me/logout': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/users/me/provider-models': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/users/me/provider-settings': {
    input: {} | {};
    output: components['schemas']['GenericObject'] | components['schemas']['GenericObject'];
  };
  '/users/me/push/devices': {
    input: {} | {};
    output: components['schemas']['GenericObject'] | components['schemas']['GenericObject'];
  };
  '/users/me/push/devices/:deviceId': {
    input: {
      deviceId: string;
    };
    output: components['schemas']['GenericObject'];
  };
  '/users/me/push/diagnostic': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/users/me/push/send': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/users/me/session-transfer': {
    input: {};
    output: components['schemas']['PublicApiSessionTransferResponse'];
  };
  '/users/me/workspaces': {
    input: {} | {};
    output: components['schemas']['GenericObject'] | components['schemas']['GenericObject'];
  };
  '/users/me/workspaces/:workspaceId': {
    input:
      | {
          workspaceId: string;
        }
      | {
          workspaceId: string;
        };
    output: components['schemas']['GenericObject'] | components['schemas']['GenericObject'];
  };
  '/users/me/workspaces/:workspaceId/artifact': {
    input:
      | {
          workspaceId: string;
        }
      | {
          workspaceId: string;
        };
    output: unknown | components['schemas']['GenericObject'];
  };
  '/users/me/workspaces/:workspaceId/history': {
    input: {
      workspaceId: string;
    };
    output: components['schemas']['GenericObject'];
  };
  '/users/me/workspaces/:workspaceId/refresh': {
    input: {
      workspaceId: string;
    };
    output: components['schemas']['GenericObject'];
  };
  '/users/me/workspaces/company-allowlist': {
    input: {} | {};
    output: components['schemas']['GenericObject'] | components['schemas']['GenericObject'];
  };
  '/users/oauth/meta/exchange': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/users/oauth/microsoft/client-config': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/users/oauth/x/client-config': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/users/oauth/x/request-token': {
    input: {
      callbackUrl: string;
    };
    output: components['schemas']['PublicApiXRequestTokenResponse'];
  };
  '/users/refresh-token': {
    input: components['schemas']['PublicApiRefreshTokenRequest'];
    output: components['schemas']['PublicApiRefreshTokenResponse'];
  };
  '/users/telemetry': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/auth/email/demo-eligibility': {
    input: components['schemas']['PublicApiEmailRequest'];
    output: components['schemas']['PublicApiEmailDemoEligibilityResponse'];
  };
  '/auth/email/request-code': {
    input: components['schemas']['PublicApiEmailRequest'];
    output: components['schemas']['PublicApiEmailCodeRequestResponse'];
  };
  '/auth/email/verify-code': {
    input: components['schemas']['PublicApiEmailVerifyCodeRequest'];
    output: components['schemas']['PublicApiEmailVerifyCodeResponse'];
  };
  '/me/agents': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/me/agents/:agentId/tools/execute': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/me/chats': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/me/chats/search': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/me/computer-metrics': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/me/delete-account': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/me/demo-eligibility': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/me/devices': {
    input: {} | {};
    output: components['schemas']['GenericObject'] | components['schemas']['GenericObject'];
  };
  '/me/devices/:deviceId': {
    input: {
      deviceId: string;
    };
    output: components['schemas']['GenericObject'];
  };
  '/me/devices/scoped': {
    input: {} | {};
    output: components['schemas']['GenericObject'] | components['schemas']['GenericObject'];
  };
  '/me/devices/scoped/scope': {
    input: {} | {} | {};
    output:
      | components['schemas']['GenericObject']
      | components['schemas']['GenericObject']
      | components['schemas']['GenericObject'];
  };
  '/me/devices/scoped/scope/registrations': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/me/logout': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/me/provider-models': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/me/provider-settings': {
    input: {} | {};
    output: components['schemas']['GenericObject'] | components['schemas']['GenericObject'];
  };
  '/me/push/devices': {
    input: {} | {};
    output: components['schemas']['GenericObject'] | components['schemas']['GenericObject'];
  };
  '/me/push/devices/:deviceId': {
    input: {
      deviceId: string;
    };
    output: components['schemas']['GenericObject'];
  };
  '/me/push/diagnostic': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/me/push/send': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/me/session-transfer': {
    input: {};
    output: components['schemas']['PublicApiSessionTransferResponse'];
  };
  '/me/workspaces': {
    input: {} | {};
    output: components['schemas']['GenericObject'] | components['schemas']['GenericObject'];
  };
  '/me/workspaces/:workspaceId': {
    input:
      | {
          workspaceId: string;
        }
      | {
          workspaceId: string;
        };
    output: components['schemas']['GenericObject'] | components['schemas']['GenericObject'];
  };
  '/me/workspaces/:workspaceId/artifact': {
    input:
      | {
          workspaceId: string;
        }
      | {
          workspaceId: string;
        };
    output: unknown | components['schemas']['GenericObject'];
  };
  '/me/workspaces/:workspaceId/history': {
    input: {
      workspaceId: string;
    };
    output: components['schemas']['GenericObject'];
  };
  '/me/workspaces/:workspaceId/refresh': {
    input: {
      workspaceId: string;
    };
    output: components['schemas']['GenericObject'];
  };
  '/me/workspaces/company-allowlist': {
    input: {} | {};
    output: components['schemas']['GenericObject'] | components['schemas']['GenericObject'];
  };
}
