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
  '/models/:proxyPath': {
    input:
      | {
          proxyPath: string;
        }
      | {
          proxyPath: string;
        }
      | ({
          proxyPath: string;
        } & components['schemas']['GenericObject'])
      | ({
          proxyPath: string;
        } & components['schemas']['GenericObject'])
      | ({
          proxyPath: string;
        } & components['schemas']['GenericObject']);
    output:
      | components['schemas']['GenericObject']
      | components['schemas']['GenericObject']
      | components['schemas']['GenericObject']
      | components['schemas']['GenericObject']
      | components['schemas']['GenericObject'];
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
  '/users/me/delete-account': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/users/me/demo-eligibility': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/users/me/desktop/releases/:platform': {
    input: {
      platform: 'mac' | 'win' | 'linux';
    };
    output: components['schemas']['PublicApiDesktopReleaseMetadataResponse'];
  };
  '/users/me/desktop/releases/:platform/assets/:assetName': {
    input: {
      platform: 'mac' | 'win' | 'linux';
      assetName: string;
    };
    output: unknown;
  };
  '/users/me/desktop/releases/:platform/latest-mac.yml': {
    input: {
      platform: 'mac' | 'win' | 'linux';
    };
    output: unknown;
  };
  '/users/me/desktop/releases/:platform/latest.yml': {
    input: {
      platform: 'mac' | 'win' | 'linux';
    };
    output: unknown;
  };
  '/users/me/devices': {
    input: {} | components['schemas']['GenericObject'];
    output: components['schemas']['GenericObject'] | components['schemas']['GenericObject'];
  };
  '/users/me/logout': {
    input: {};
    output: components['schemas']['GenericObject'];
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
  '/me/delete-account': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/me/demo-eligibility': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/me/desktop/releases/:platform': {
    input: {
      platform: 'mac' | 'win' | 'linux';
    };
    output: components['schemas']['PublicApiDesktopReleaseMetadataResponse'];
  };
  '/me/desktop/releases/:platform/assets/:assetName': {
    input: {
      platform: 'mac' | 'win' | 'linux';
      assetName: string;
    };
    output: unknown;
  };
  '/me/desktop/releases/:platform/latest-mac.yml': {
    input: {
      platform: 'mac' | 'win' | 'linux';
    };
    output: unknown;
  };
  '/me/desktop/releases/:platform/latest.yml': {
    input: {
      platform: 'mac' | 'win' | 'linux';
    };
    output: unknown;
  };
  '/me/devices': {
    input: {} | components['schemas']['GenericObject'];
    output: components['schemas']['GenericObject'] | components['schemas']['GenericObject'];
  };
  '/me/logout': {
    input: {};
    output: components['schemas']['GenericObject'];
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
}
