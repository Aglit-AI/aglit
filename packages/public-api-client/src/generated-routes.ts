import type { components } from '@aglit-ai/types/generated/public-api-types';

export interface GeneratedPublicApiRoutes {
  '/companies/join-options': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/companies/join-requests': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/companies/join-requests/:requestId/approve': {
    input: {
  "requestId": string;
};
    output: components['schemas']['GenericObject'];
  };
  '/companies/join-requests/:requestId/reject': {
    input: {
  "requestId": string;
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
    input: components['schemas']['PublicApiDemoRequest'];
    output: components['schemas']['PublicApiDemoRequestResponse'];
  };
  '/models/:proxyPath': {
    input: {
  "proxyPath": string;
} | {
  "proxyPath": string;
} & components['schemas']['GenericObject'];
    output: components['schemas']['GenericObject'];
  };
  '/subdomains/register-device': {
    input: components['schemas']['PublicApiDeviceTunnelRegistrationRequest'];
    output: components['schemas']['PublicApiDeviceTunnelTokenResponse'];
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
    input: {};
    output: components['schemas']['GenericObject'] | components['schemas']['PublicApiUserResponse'];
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
  "platform": "mac" | "win" | "linux";
};
    output: components['schemas']['PublicApiDesktopReleaseMetadataResponse'];
  };
  '/users/me/desktop/releases/:platform/assets/:assetName': {
    input: {
  "platform": "mac" | "win" | "linux";
  "assetName": string;
};
    output: unknown;
  };
  '/users/me/desktop/releases/:platform/latest-mac.yml': {
    input: {
  "platform": "mac" | "win" | "linux";
};
    output: unknown;
  };
  '/users/me/desktop/releases/:platform/latest.yml': {
    input: {
  "platform": "mac" | "win" | "linux";
};
    output: unknown;
  };
  '/users/me/devices': {
    input: {} | components['schemas']['GenericObject'];
    output: components['schemas']['PublicApiRemoteDesktopDeviceListResponse'] | components['schemas']['GenericObject'];
  };
  '/users/me/devices/:deviceId': {
    input: {
  "deviceId": string;
};
    output: {
  "success": boolean;
  "remainingDevices": number;
};
  };
  '/users/me/logout': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/users/me/push/devices': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/users/me/push/devices/:deviceId': {
    input: {
  "deviceId": string;
};
    output: components['schemas']['GenericObject'];
  };
  '/users/me/push/diagnostic': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/users/me/push/notifications/latest': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/users/me/push/send': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/users/me/push/webpush-config': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/users/me/session-transfer': {
    input: {};
    output: {
  "sessionId": string;
  "csrfToken": string;
  "accessToken"?: unknown;
  "refreshToken"?: unknown;
  "accessTokenExpiresAt"?: unknown;
};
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
  "callbackUrl": string;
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
  "platform": "mac" | "win" | "linux";
};
    output: components['schemas']['PublicApiDesktopReleaseMetadataResponse'];
  };
  '/me/desktop/releases/:platform/assets/:assetName': {
    input: {
  "platform": "mac" | "win" | "linux";
  "assetName": string;
};
    output: unknown;
  };
  '/me/desktop/releases/:platform/latest-mac.yml': {
    input: {
  "platform": "mac" | "win" | "linux";
};
    output: unknown;
  };
  '/me/desktop/releases/:platform/latest.yml': {
    input: {
  "platform": "mac" | "win" | "linux";
};
    output: unknown;
  };
  '/me/devices/:deviceId': {
    input: {
  "deviceId": string;
};
    output: components['schemas']['GenericObject'];
  };
  '/me/logout': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/me/push/devices': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/me/push/devices/:deviceId': {
    input: {
  "deviceId": string;
};
    output: components['schemas']['GenericObject'];
  };
  '/me/push/diagnostic': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/me/push/notifications/latest': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/me/push/send': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/me/push/webpush-config': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/me/session-transfer': {
    input: {};
    output: {
  "sessionId": string;
  "csrfToken": string;
  "accessToken"?: unknown;
  "refreshToken"?: unknown;
  "accessTokenExpiresAt"?: unknown;
};
  };
}

export type GeneratedPublicApiRouteSpec = {
  pathTemplate: string;
  method: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  methods: Array<'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'>;
  target: 'api' | 'root';
  responseKind: 'json' | 'arrayBuffer' | 'text' | 'void';
};

export const GENERATED_PUBLIC_API_ROUTE_SPECS = {
  '/companies/join-options': {
    pathTemplate: '/companies/join-options',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
  },
  '/companies/join-requests': {
    pathTemplate: '/companies/join-requests',
    method: 'GET',
    methods: ["GET","POST"],
    target: 'api',
    responseKind: 'json',
  },
  '/companies/join-requests/:requestId/approve': {
    pathTemplate: '/companies/join-requests/:requestId/approve',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
  },
  '/companies/join-requests/:requestId/reject': {
    pathTemplate: '/companies/join-requests/:requestId/reject',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
  },
  '/companies/join-requests/pending': {
    pathTemplate: '/companies/join-requests/pending',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
  },
  '/companies/me/roles': {
    pathTemplate: '/companies/me/roles',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
  },
  '/companies/members': {
    pathTemplate: '/companies/members',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
  },
  '/demo-requests': {
    pathTemplate: '/demo-requests',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
  },
  '/models/:proxyPath': {
    pathTemplate: '/models/:proxyPath',
    method: 'GET',
    methods: ["DELETE","GET","PATCH","POST","PUT"],
    target: 'api',
    responseKind: 'json',
  },
  '/subdomains/register-device': {
    pathTemplate: '/subdomains/register-device',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
  },
  '/subscriptions/cancel': {
    pathTemplate: '/subscriptions/cancel',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
  },
  '/subscriptions/checkout': {
    pathTemplate: '/subscriptions/checkout',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
  },
  '/subscriptions/receipts': {
    pathTemplate: '/subscriptions/receipts',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
  },
  '/subscriptions/status': {
    pathTemplate: '/subscriptions/status',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
  },
  '/subscriptions/upgrade': {
    pathTemplate: '/subscriptions/upgrade',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
  },
  '/users/create-with-oauth': {
    pathTemplate: '/users/create-with-oauth',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
  },
  '/users/me': {
    pathTemplate: '/users/me',
    method: 'GET',
    methods: ["DELETE","GET","PUT"],
    target: 'api',
    responseKind: 'json',
  },
  '/users/me/delete-account': {
    pathTemplate: '/users/me/delete-account',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
  },
  '/users/me/demo-eligibility': {
    pathTemplate: '/users/me/demo-eligibility',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
  },
  '/users/me/desktop/releases/:platform': {
    pathTemplate: '/users/me/desktop/releases/:platform',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
  },
  '/users/me/desktop/releases/:platform/assets/:assetName': {
    pathTemplate: '/users/me/desktop/releases/:platform/assets/:assetName',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'arrayBuffer',
  },
  '/users/me/desktop/releases/:platform/latest-mac.yml': {
    pathTemplate: '/users/me/desktop/releases/:platform/latest-mac.yml',
    method: 'GET',
    methods: ["GET","HEAD"],
    target: 'api',
    responseKind: 'json',
  },
  '/users/me/desktop/releases/:platform/latest.yml': {
    pathTemplate: '/users/me/desktop/releases/:platform/latest.yml',
    method: 'GET',
    methods: ["GET","HEAD"],
    target: 'api',
    responseKind: 'json',
  },
  '/users/me/devices': {
    pathTemplate: '/users/me/devices',
    method: 'GET',
    methods: ["GET","POST"],
    target: 'api',
    responseKind: 'json',
  },
  '/users/me/devices/:deviceId': {
    pathTemplate: '/users/me/devices/:deviceId',
    method: 'DELETE',
    methods: ["DELETE"],
    target: 'api',
    responseKind: 'json',
  },
  '/users/me/logout': {
    pathTemplate: '/users/me/logout',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
  },
  '/users/me/push/devices': {
    pathTemplate: '/users/me/push/devices',
    method: 'GET',
    methods: ["GET","POST"],
    target: 'api',
    responseKind: 'json',
  },
  '/users/me/push/devices/:deviceId': {
    pathTemplate: '/users/me/push/devices/:deviceId',
    method: 'DELETE',
    methods: ["DELETE"],
    target: 'api',
    responseKind: 'json',
  },
  '/users/me/push/diagnostic': {
    pathTemplate: '/users/me/push/diagnostic',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
  },
  '/users/me/push/notifications/latest': {
    pathTemplate: '/users/me/push/notifications/latest',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
  },
  '/users/me/push/send': {
    pathTemplate: '/users/me/push/send',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
  },
  '/users/me/push/webpush-config': {
    pathTemplate: '/users/me/push/webpush-config',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
  },
  '/users/me/session-transfer': {
    pathTemplate: '/users/me/session-transfer',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
  },
  '/users/oauth/meta/exchange': {
    pathTemplate: '/users/oauth/meta/exchange',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
  },
  '/users/oauth/microsoft/client-config': {
    pathTemplate: '/users/oauth/microsoft/client-config',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
  },
  '/users/oauth/x/client-config': {
    pathTemplate: '/users/oauth/x/client-config',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
  },
  '/users/oauth/x/request-token': {
    pathTemplate: '/users/oauth/x/request-token',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
  },
  '/users/refresh-token': {
    pathTemplate: '/users/refresh-token',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
  },
  '/users/telemetry': {
    pathTemplate: '/users/telemetry',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
  },
  '/auth/email/demo-eligibility': {
    pathTemplate: '/auth/email/demo-eligibility',
    method: 'POST',
    methods: ["POST"],
    target: 'root',
    responseKind: 'json',
  },
  '/auth/email/request-code': {
    pathTemplate: '/auth/email/request-code',
    method: 'POST',
    methods: ["POST"],
    target: 'root',
    responseKind: 'json',
  },
  '/auth/email/verify-code': {
    pathTemplate: '/auth/email/verify-code',
    method: 'POST',
    methods: ["POST"],
    target: 'root',
    responseKind: 'json',
  },
  '/me/delete-account': {
    pathTemplate: '/me/delete-account',
    method: 'POST',
    methods: ["POST"],
    target: 'root',
    responseKind: 'json',
  },
  '/me/demo-eligibility': {
    pathTemplate: '/me/demo-eligibility',
    method: 'GET',
    methods: ["GET"],
    target: 'root',
    responseKind: 'json',
  },
  '/me/desktop/releases/:platform': {
    pathTemplate: '/me/desktop/releases/:platform',
    method: 'GET',
    methods: ["GET"],
    target: 'root',
    responseKind: 'json',
  },
  '/me/desktop/releases/:platform/assets/:assetName': {
    pathTemplate: '/me/desktop/releases/:platform/assets/:assetName',
    method: 'GET',
    methods: ["GET"],
    target: 'root',
    responseKind: 'arrayBuffer',
  },
  '/me/desktop/releases/:platform/latest-mac.yml': {
    pathTemplate: '/me/desktop/releases/:platform/latest-mac.yml',
    method: 'GET',
    methods: ["GET","HEAD"],
    target: 'root',
    responseKind: 'json',
  },
  '/me/desktop/releases/:platform/latest.yml': {
    pathTemplate: '/me/desktop/releases/:platform/latest.yml',
    method: 'GET',
    methods: ["GET","HEAD"],
    target: 'root',
    responseKind: 'json',
  },
  '/me/devices/:deviceId': {
    pathTemplate: '/me/devices/:deviceId',
    method: 'DELETE',
    methods: ["DELETE"],
    target: 'root',
    responseKind: 'json',
  },
  '/me/logout': {
    pathTemplate: '/me/logout',
    method: 'POST',
    methods: ["POST"],
    target: 'root',
    responseKind: 'json',
  },
  '/me/push/devices': {
    pathTemplate: '/me/push/devices',
    method: 'GET',
    methods: ["GET","POST"],
    target: 'root',
    responseKind: 'json',
  },
  '/me/push/devices/:deviceId': {
    pathTemplate: '/me/push/devices/:deviceId',
    method: 'DELETE',
    methods: ["DELETE"],
    target: 'root',
    responseKind: 'json',
  },
  '/me/push/diagnostic': {
    pathTemplate: '/me/push/diagnostic',
    method: 'POST',
    methods: ["POST"],
    target: 'root',
    responseKind: 'json',
  },
  '/me/push/notifications/latest': {
    pathTemplate: '/me/push/notifications/latest',
    method: 'GET',
    methods: ["GET"],
    target: 'root',
    responseKind: 'json',
  },
  '/me/push/send': {
    pathTemplate: '/me/push/send',
    method: 'POST',
    methods: ["POST"],
    target: 'root',
    responseKind: 'json',
  },
  '/me/push/webpush-config': {
    pathTemplate: '/me/push/webpush-config',
    method: 'GET',
    methods: ["GET"],
    target: 'root',
    responseKind: 'json',
  },
  '/me/session-transfer': {
    pathTemplate: '/me/session-transfer',
    method: 'GET',
    methods: ["GET"],
    target: 'root',
    responseKind: 'json',
  },
} as const satisfies Record<keyof GeneratedPublicApiRoutes, GeneratedPublicApiRouteSpec>;
