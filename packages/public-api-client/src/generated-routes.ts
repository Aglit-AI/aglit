import type { components } from '@aglit-ai/types/generated/public-api-types';

export interface GeneratedPublicApiRoutes {
  '/_sites/context': {
    input: {};
    output: {
  "site": {
  "name": string;
  "displayName": string;
  "description": string;
  "deviceId": string;
  "employeeId": string;
};
  "user": {
  "email": string;
};
  "teamId": string;
};
  };
  '/companies/email-access': {
    input: {
  "email": string;
};
    output: {
  "allowed": boolean;
};
  };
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
  '/companies/me/team-invitations': {
    input: {};
    output: {
  "invitations": components['schemas']['PublicApiTeamInvitation'][];
};
  };
  '/companies/members': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/companies/teams/:teamId/accept': {
    input: {
  "teamId": string;
} & {
  "expectedRevision"?: number;
};
    output: components['schemas']['PublicApiTeamInvitation'];
  };
  '/companies/teams/:teamId/access': {
    input: {
  "teamId": string;
} | {
  "teamId": string;
} & ({
  "action": "invite" | "approve_invite" | "reject_invite" | "revoke" | "retry_invitation";
  "value": string;
  "role"?: components['schemas']['TeamRole'];
  "reason"?: string;
  "requestId"?: string;
});
    output: components['schemas']['PublicApiTeamAccess'];
  };
  '/companies/teams/:teamId/autopilot-request': {
    input: {
  "teamId": string;
} & {
  "enabled": boolean;
  "expectedRevision": number;
};
    output: components['schemas']['TeamAutopilotRequest'];
  };
  '/companies/teams/:teamId/invitation': {
    input: {
  "teamId": string;
};
    output: components['schemas']['PublicApiTeamInvitation'];
  };
  '/companies/teams/:teamId/invite-link-request': {
    input: {
  "teamId": string;
} & {
  "enabled": boolean;
  "patterns": components['schemas']['TeamInviteLinkPatterns'];
  "role"?: components['schemas']['TeamInviteLinkRole'];
  "expectedRevision": number;
};
    output: components['schemas']['TeamInviteLinkRequest'];
  };
  '/companies/teams/:teamId/reject': {
    input: {
  "teamId": string;
};
    output: {
  "rejected": true;
};
  };
  '/companies/teams/:teamId/task-ids': {
    input: {
  "teamId": string;
} & ({
  "action": "read";
} | {
  "action": "write";
  "prefix": string;
  "expectedRevision": number;
} | {
  "action": "reserve";
  "taskId": string;
});
    output: {
  "prefix": string;
  "nextNumber": number;
  "revision": number;
  "canManage": boolean;
  "ticketId"?: string;
  "ticketNumber"?: number;
};
  };
  '/companies/teams/:teamId/task-slots': {
    input: {
  "teamId": string;
} & ({
  "action": "configure" | "claim" | "release" | "available" | "list" | "resize" | "isolate" | "unisolate" | "check_isolation" | "lend_isolation" | "restore_isolation";
  "originalBinding"?: string;
  "binding"?: string;
  "explicitLimits"?: boolean;
  "cursor"?: string;
  "teamConcurrencyId"?: string;
  "employeeConcurrencyId"?: string;
  "employeeId"?: string;
  "teamMaxConcurrency"?: number;
  "employeeMaxConcurrency"?: number;
  "permit"?: string;
});
    output: {
  "cursor"?: string;
  "groups"?: {
  "scope": string;
  "id": string;
  "employeeId"?: string;
  "limit"?: number;
  "inUse": number;
  "isolated"?: boolean;
}[];
  "isolated"?: boolean;
  "slotContract"?: string;
  "slotEnvironment"?: string;
  "slotActions"?: string[];
  "temporary"?: boolean;
  "checkOtherRuns"?: boolean;
  "teamMaxConcurrency"?: number;
  "employeeMaxConcurrency"?: number;
  "available"?: number;
  "granted"?: boolean;
};
  };
  '/companies/teams/:teamId/voice-preference': {
    input: {
  "teamId": string;
} & ({
  "action": "read";
} | {
  "action": "write";
  "realtimeVoice": "juniper" | "maple" | "spruce" | "ember" | "vale" | "breeze" | "arbor" | "sol" | "cove" | null;
});
    output: {
  "realtimeVoice": "juniper" | "maple" | "spruce" | "ember" | "vale" | "breeze" | "arbor" | "sol" | "cove" | null;
  "canManage": boolean;
};
  };
  '/demo-requests': {
    input: components['schemas']['PublicApiDemoRequest'];
    output: components['schemas']['PublicApiDemoRequestResponse'];
  };
  '/device-recovery/poll': {
    input: Record<string, unknown>;
    output: {
  "restart": components['schemas']['PublicApiVmRestart'] | unknown;
};
  };
  '/device-recovery/restarts': {
    input: {
  "employee_id": string;
  "request_id": string;
};
    output: components['schemas']['PublicApiVmRestart'];
  };
  '/device-recovery/result': {
    input: {
  "request_id": string;
  "status": "restart_started" | "failed";
};
    output: components['schemas']['PublicApiVmRestart'];
  };
  '/devices/heartbeat': {
    input: components['schemas']['PublicApiDeviceHeartbeatRequest'];
    output: {
  "success": boolean;
};
  };
  '/devices/relay': {
    input: {};
    output: {
  "sharedRelay": true;
};
  };
  '/downloads/customer/mac': {
    input: {};
    output: components['schemas']['PublicCustomerStoreDownload'];
  };
  '/downloads/customer/mac/factories/:archiveName': {
    input: {
  "archiveName": string;
};
    output: unknown;
  };
  '/downloads/customer/mac/versions/:version/assets/:assetName': {
    input: {
  "version": string;
  "assetName": string;
};
    output: unknown;
  };
  '/downloads/customer/windows': {
    input: {};
    output: components['schemas']['PublicCustomerStoreDownload'];
  };
  '/downloads/customer/windows/versions/:version/assets/:assetName': {
    input: {
  "version": string;
  "assetName": string;
};
    output: unknown;
  };
  '/models/:proxyPath': {
    input: {
  "proxyPath": string;
} | {
  "proxyPath": string;
} & components['schemas']['GenericObject'];
    output: components['schemas']['GenericObject'];
  };
  '/models/backend-api/aura/identity': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/models/backend-api/aura/site_status': {
    input: {
  "site_url": string;
  "url_request_source": string;
  "conversation_id"?: string;
  "turn_id"?: string;
};
    output: components['schemas']['GenericObject'];
  };
  '/models/voice/realtime': {
    input: {
  "sdp": string;
  "voice"?: "juniper" | "maple" | "spruce" | "ember" | "vale" | "breeze" | "arbor" | "sol" | "cove";
};
    output: {
  "sdp": string;
};
  };
  '/pipeline': {
    input: {};
    output: unknown;
  };
  '/pipeline/archived-history': {
    input: {};
    output: unknown;
  };
  '/pipeline/commands': {
    input: {};
    output: unknown;
  };
  '/pipeline/commits': {
    input: {};
    output: unknown;
  };
  '/pipeline/controls': {
    input: {};
    output: unknown;
  };
  '/pipeline/native-recovery-capabilities': {
    input: {};
    output: unknown;
  };
  '/pipeline/package-cd': {
    input: {};
    output: unknown;
  };
  '/pipeline/package-cd/build-current': {
    input: {};
    output: unknown;
  };
  '/pipeline/package-cd/gates': {
    input: {};
    output: unknown;
  };
  '/pipeline/package-cd/recovery': {
    input: {};
    output: unknown;
  };
  '/pipeline/package-cd/runners/eglit/execution': {
    input: {};
    output: unknown;
  };
  '/pipeline/package-cd/runners/eglit/gates': {
    input: {};
    output: unknown;
  };
  '/pipeline/package-cd/runners/eglit/logs': {
    input: {};
    output: unknown;
  };
  '/pipeline/package-cd/runners/eglit/recovery': {
    input: {};
    output: unknown;
  };
  '/pipeline/package-cd/runners/eglit/report': {
    input: {};
    output: unknown;
  };
  '/pipeline/pipelines': {
    input: {};
    output: unknown;
  };
  '/pipeline/retirement-archive': {
    input: {};
    output: unknown;
  };
  '/pipeline/runner': {
    input: {};
    output: unknown;
  };
  '/pipeline/runner/connection': {
    input: {};
    output: unknown;
  };
  '/pipeline/runs': {
    input: {};
    output: unknown;
  };
  '/pipeline/runs/:runId': {
    input: {};
    output: unknown;
  };
  '/pipeline/runs/:runId/steps/:attemptId/logs': {
    input: {};
    output: unknown;
  };
  '/pipeline/service-controls': {
    input: {};
    output: unknown;
  };
  '/pipeline/service-status': {
    input: {};
    output: unknown;
  };
  '/pipeline/store-review-note': {
    input: {};
    output: unknown;
  };
  '/pipeline/workflow-history': {
    input: {};
    output: unknown;
  };
  '/subdomains/device-health': {
    input: {} | {
  "origin": string;
};
    output: {
  "success": true;
  "route"?: "shared-relay" | "reverse-relay" | "local" | "tailscale" | "direct-http" | "private-tunnel";
} | {
  "success": true;
};
  };
  '/subdomains/register-device': {
    input: components['schemas']['PublicApiDeviceTunnelRegistrationRequest'];
    output: components['schemas']['PublicApiDeviceTunnelTokenResponse'];
  };
  '/subscriptions/access': {
    input: {};
    output: components['schemas']['SubscriptionAccessStatus'];
  };
  '/subscriptions/cancel': {
    input: {};
    output: unknown;
  };
  '/subscriptions/checkout': {
    input: Record<string, unknown>;
    output: {
  "url": string;
};
  };
  '/subscriptions/mac/verify': {
    input: {
  "purchaseId": string;
};
    output: components['schemas']['SubscriptionAccessStatus'];
  };
  '/subscriptions/mobile': {
    input: {};
    output: components['schemas']['MobileSubscriptionStatus'];
  };
  '/subscriptions/mobile/verify': {
    input: {
  "store": "apple" | "google";
  "purchaseId": string;
};
    output: components['schemas']['MobileSubscriptionStatus'];
  };
  '/subscriptions/portal': {
    input: Record<string, unknown>;
    output: {
  "url": string;
};
  };
  '/subscriptions/receipts': {
    input: {};
    output: unknown;
  };
  '/subscriptions/status': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/subscriptions/upgrade': {
    input: {};
    output: unknown;
  };
  '/subscriptions/windows/session': {
    input: {
  "plan"?: "monthly" | "yearly";
};
    output: {
  "serviceTicket": string;
  "publisherUserId": string;
  "plan": "monthly";
  "storeId": "9PK11WMNKCJX";
  "billingPeriod": "month";
} | {
  "serviceTicket": string;
  "publisherUserId": string;
  "plan": "yearly";
  "storeId": "9NRRSX6GNSL0";
  "billingPeriod": "year";
};
  };
  '/subscriptions/windows/verify': {
    input: {
  "storeKey": string;
};
    output: components['schemas']['SubscriptionAccessStatus'];
  };
  '/team/access': {
    input: {} | {
  "action": "invite";
  "role"?: components['schemas']['TeamRole'];
  "teamId": string;
  "expectedRevision": number;
  "email": string;
} | {
  "action": "resend_invitation" | "retry_invitation";
  "teamId": string;
  "expectedRevision": number;
  "email": string;
} | {
  "action": string;
  "teamId": string;
  "teamName": string;
  "expectedTeamName": string;
} | {
  "action": string;
  "teamId": string;
  "sourceTeamId": string;
  "deviceId": string;
} | {
  "action": "locate_device" | "bring_in_device";
  "teamId": string;
  "deviceId": string;
} | {
  "action": string;
  "teamId": string;
  "expectedRevision": number;
  "email": string;
} | {
  "action": string;
  "teamId": string;
  "expectedRevision": number;
  "email": string;
  "role": components['schemas']['TeamRole'];
};
    output: components['schemas']['TeamManagementSnapshot'] | components['schemas']['TeamManagementTeam'];
  };
  '/team/account-pool': {
    input: {
  "teamId": string;
} | {
  "teamId": string;
  "expectedRevision": number;
  "accounts": components['schemas']['TeamAccountPoolReference'][];
} | {
  "action": string;
  "teamId": string;
  "deviceId": string;
  "expectedRevision": number;
  "sourceRevision": number;
  "accounts": components['schemas']['TeamAccountPoolReference'][];
};
    output: components['schemas']['TeamAccountPoolSnapshot'];
  };
  '/team/computer-transfer': {
    input: {
  "action": string;
  "requestId": string;
  "sourceTeamId": string;
  "targetTeamId": string;
  "deviceId": string;
  "publicKey": string;
  "signature": string;
} | {
  "action": string;
  "requestId": string;
  "deviceId": string;
  "recipientEmail": string;
  "fingerprint": string;
  "leaveSourceWithoutManager": boolean;
} | {
  "action": string;
  "teamId": string;
} | {
  "action": string;
  "requestId": string;
  "deviceId": string;
};
    output: {
  "requestId": string;
  "deviceId": string;
  "targetTeamId": string;
  "recipientEmail": string;
  "fingerprint": string;
  "status": "pending" | "approved";
} | {
  "requestId": string;
  "deviceId": string;
  "status": "declined";
} | {
  "transfers": {
  "requestId": string;
  "deviceId": string;
  "targetTeamId": string;
  "targetTeamName": string;
  "recipientEmail": string;
  "fingerprint": string;
  "expiresAt": number;
  "removesManager": boolean;
}[];
};
  };
  '/team/enrollment': {
    input: {
  "teamId": string;
};
    output: {
  "proposal": {
  "teamId": string;
  "requestId": string;
  "computers": {
  "deviceId": string;
  "publicKey": string;
}[];
};
  "computerNames": Record<string, string>;
};
  };
  '/team/membership': {
    input: {
  "action": "leave" | "decline";
  "teamId": string;
  "expectedRevision": number;
};
    output: {
  "teamId": string;
  "status": string;
};
  };
  '/team/owner': {
    input: {} | {
  "action": string;
  "teamId": string;
  "ownerEmail": string;
  "expectedRevision": number;
} | {
  "action": "accept" | "reject" | "cancel";
  "teamId": string;
  "requestId": string;
};
    output: {
  "requests": components['schemas']['TeamOwnershipRequest'][];
} | {
  "request": components['schemas']['TeamOwnershipRequest'] | unknown;
};
  };
  '/team/retire': {
    input: {
  "teamId": string;
  "expectedRevision": number;
};
    output: {
  "teamId": string;
  "status": string;
};
  };
  '/team/sessions': {
    input: {
  "teamId": string;
};
    output: {
  "members": {
  "email": string;
  "available": boolean;
  "sessions": {
  "createdAt"?: string;
  "lastActivityAt"?: string;
  "app"?: "Desktop" | "Mobile" | "Console/web" | "CLI";
  "platform"?: string;
  "deviceName"?: string;
  "approximateLocation"?: string;
}[];
}[];
};
  };
  '/team/setup': {
    input: components['schemas']['AccountTeamSetup'];
    output: components['schemas']['TeamManagementTeam'];
  };
  '/team/squads': {
    input: {
  "action": "list_squads" | "save_squad" | "delete_squad";
  "teamId": string;
  "expectedRevision"?: number;
  "squadId"?: string;
  "name"?: string;
  "memberEmails"?: string[];
};
    output: {
  "squads": {
  "id": string;
  "name": string;
  "memberEmails": string[];
}[];
  "eligibleMembers": string[];
  "canManage": boolean;
  "revision": number;
};
  };
  '/users/auth/passkeys/complete': {
    input: {
  "ticket": string;
};
    output: components['schemas']['GenericObject'];
  };
  '/users/auth/passkeys/options': {
    input: {
  "ticket": string;
};
    output: components['schemas']['GenericObject'];
  };
  '/users/auth/passkeys/page': {
    input: {};
    output: unknown;
  };
  '/users/auth/passkeys/verify': {
    input: {
  "ticket": string;
  "credential": Record<string, unknown>;
};
    output: components['schemas']['GenericObject'];
  };
  '/users/auth/web-handoff/redeem': {
    input: components['schemas']['GenericObject'];
    output: components['schemas']['GenericObject'];
  };
  '/users/create-with-oauth': {
    input: components['schemas']['PublicApiCreateUserWithOAuthRequest'];
    output: components['schemas']['PublicApiCreateUserWithOAuthResponse'];
  };
  '/users/me': {
    input: {} | components['schemas']['PublicApiUpdateUserProfileRequest'];
    output: components['schemas']['GenericObject'] | components['schemas']['PublicApiUserResponse'] | components['schemas']['PublicApiUpdateUserProfileResponse'];
  };
  '/users/me/chat-stars': {
    input: {};
    output: {
  "choices": components['schemas']['PublicApiChatStarChoice'][];
  "viewerEmail"?: string;
};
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
    input: {
  "view"?: "roster" | "enrollment";
  "includePeerRoutes"?: boolean;
} | components['schemas']['PublicApiComputerRegistrationRequest'];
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
  '/users/me/devices/:deviceId/heartbeat': {
    input: {
  "deviceId": string;
} & components['schemas']['PublicApiDeviceHeartbeatRequest'];
    output: {
  "success": boolean;
};
  };
  '/users/me/export': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/users/me/folder-sync/changed': {
    input: {};
    output: unknown;
  };
  '/users/me/logout': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/users/me/new-chat-project/:employeeId': {
    input: {
  "employeeId": string;
};
    output: {
  "employeeProjectId": string | null;
  "overallProjectId": string | null;
  "employeeProjectName"?: string | null;
  "overallProjectName"?: string | null;
};
  };
  '/users/me/new-chat-project/:employeeId/use': {
    input: {
  "employeeId": string;
} & {
  "projectId": string;
  "projectName"?: string;
};
    output: {
  "saved": boolean;
};
  };
  '/users/me/oauth/google/mailbox': {
    input: {
  "oauthClientId": string;
  "authorizationCode"?: string;
  "redirectUri"?: string;
  "refreshToken"?: string;
  "email"?: string;
};
    output: {
  "email": string;
  "accessToken": string;
  "refreshToken"?: string;
  "expiresIn": number;
  "scopes": string[];
};
  };
  '/users/me/opened-chats': {
    input: {} | {
  "chats": components['schemas']['PublicApiOpenedChat'][];
};
    output: components['schemas']['PublicApiOpenedChatLayoutResponse'] | {
  "saved": boolean;
};
  };
  '/users/me/passkeys': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/users/me/passkeys/disable': {
    input: Record<string, unknown>;
    output: components['schemas']['GenericObject'];
  };
  '/users/me/passkeys/enroll': {
    input: Record<string, unknown>;
    output: components['schemas']['GenericObject'];
  };
  '/users/me/project-devices/:deviceId': {
    input: {
  "deviceId": string;
};
    output: {
  "deviceId": string;
  "publicKey": string;
  "publicKeyFingerprint": string;
  "teamId": unknown;
};
  };
  '/users/me/push/attention': {
    input: {
  "recipientEmails": string[];
  "attention": {
  "employeeId": string;
  "sessionId": string;
  "deviceId": string;
  "eventId": string;
  "createdAt": string;
  "attentionKind": "open_window" | "reply" | "speak" | "clarification" | "approval";
};
};
    output: components['schemas']['GenericObject'];
  };
  '/users/me/push/devices': {
    input: {
  "recipientEmail"?: string;
} | components['schemas']['PublicApiPushDeviceRegistrationRequest'];
    output: components['schemas']['GenericObject'] | components['schemas']['PublicApiPushDeviceRegistrationResponse'];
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
  '/users/me/push/notifications': {
    input: {
  "limit"?: number;
  "scope"?: "participants" | "all";
  "before"?: string;
};
    output: {
  "success": boolean;
  "nextCursor": unknown;
  "notifications": {
  "id": string;
  "type": string;
  "title": string;
  "body": string;
  "imageUrl"?: unknown;
  "createdAt": string;
  "outcome": "delivered" | "partially_delivered" | "failed" | "suppressed" | "no_devices";
  "deliveredCount": number;
  "attempts": {
  "deviceId": string;
  "platform": "ios" | "android" | "web";
  "service": "apns" | "fcm" | "expo" | "webpush";
  "success": boolean;
  "suppressed"?: boolean;
  "reason"?: string;
  "error"?: string;
}[];
  "attention"?: {
  "eventId"?: string;
  "employeeId": string;
  "sessionId": string;
  "deviceId": string;
  "taskId"?: string;
  "taskName"?: string;
  "ticketId"?: string;
  "agentName"?: string;
  "attentionKind"?: string;
};
}[];
};
  };
  '/users/me/push/notifications/latest': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/users/me/push/notifications/provider-accounts-changed': {
    input: {};
    output: unknown;
  };
  '/users/me/push/notifications/stream': {
    input: {
  "after"?: string;
};
    output: unknown;
  };
  '/users/me/push/preferences': {
    input: {} | components['schemas']['PublicApiPushNotificationPreferencesUpdateRequest'];
    output: components['schemas']['PublicApiPushNotificationPreferencesResponse'];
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
  '/users/me/session/confirm': {
    input: Record<string, unknown>;
    output: {
  "confirmed": boolean;
};
  };
  '/users/me/sessions': {
    input: {};
    output: {
  "bulkSignOutAvailable": boolean;
  "sessions": {
  "sessionId": string;
  "current": boolean;
  "createdAt"?: string;
  "expiresAt": string;
  "lastActivityAt"?: string;
  "app"?: "Desktop" | "Mobile" | "Console/web" | "CLI";
  "platform"?: string;
  "deviceName"?: string;
  "approximateLocation"?: string;
  "ipAddress"?: string;
}[];
};
  };
  '/users/me/sessions/logout': {
    input: {
  "targetSessionId": string;
} | {
  "scope": "others";
};
    output: {
  "success": boolean;
};
  };
  '/users/me/web-handoff': {
    input: components['schemas']['GenericObject'];
    output: components['schemas']['GenericObject'];
  };
  '/users/me/web-handoff/:ticket': {
    input: {
  "ticket": string;
};
    output: components['schemas']['GenericObject'];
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
  '/auth/native/browser-session': {
    input: {};
    output: {
  "sessionId": string;
  "csrfToken": string;
  "user": components['schemas']['GenericObject'];
  "expiresAt": string;
};
  };
  '/auth/native/exchange': {
    input: {
  "requestId": string;
  "codeVerifier": string;
};
    output: {
  "sessionId": string;
  "csrfToken": string;
  "user": components['schemas']['GenericObject'];
  "expiresAt": string;
};
  };
  '/auth/native/start': {
    input: {
  "providerId": string;
  "codeChallenge": string;
  "browserSession"?: boolean;
  "computerId"?: string;
};
    output: {
  "requestId": string;
  "authorizationUrl": string;
  "expiresAt": string;
  "userCode"?: string;
};
  };
  '/auth/passkeys/complete': {
    input: {
  "ticket": string;
};
    output: components['schemas']['GenericObject'];
  };
  '/auth/passkeys/options': {
    input: {
  "ticket": string;
};
    output: components['schemas']['GenericObject'];
  };
  '/auth/passkeys/page': {
    input: {};
    output: unknown;
  };
  '/auth/passkeys/verify': {
    input: {
  "ticket": string;
  "credential": Record<string, unknown>;
};
    output: components['schemas']['GenericObject'];
  };
  '/auth/providers': {
    input: {};
    output: {
  "version": 1;
  "deploymentMode": "hosted" | "self-hosted";
  "capabilities"?: {
  "browserAccountSession"?: boolean;
  "email": {
  "enabled": boolean;
};
};
  "billing": {
  "provider": "stripe" | "disabled";
  "enabled": boolean;
};
  "deviceTransport"?: {
  "provider": "relay" | "cloudflare" | "tailscale" | "custom";
  "tailnet"?: string;
  "port"?: number;
};
  "workerIdentityPublicKey"?: string;
  "providers": {
  "id": string;
  "displayName": string;
  "iconUrl"?: string;
  "protocol": "native" | "oidc";
}[];
};
  };
  '/auth/providers/:providerId/callback': {
    input: {
  "providerId": string;
} & {
  "code"?: string;
  "state": string;
  "error"?: string;
  "error_description"?: string;
  "iss"?: string;
  "session_state"?: string;
};
    output: unknown;
  };
  '/auth/providers/:providerId/link': {
    input: {
  "providerId": string;
} | {
  "providerId": string;
} & {
  "confirm": boolean;
};
    output: {
  "displayName": string;
  "email": string;
  "csrfToken": string;
} | {
  "redirectUrl": string;
  "native": boolean;
};
  };
  '/auth/providers/:providerId/start': {
    input: {
  "providerId": string;
} & {
  "return_to"?: string;
} | {
  "providerId": string;
} & {
  "native_request": string;
};
    output: unknown;
  };
  '/auth/session/sync': {
    input: {
  "sessionId": string;
  "csrfToken": string;
  "accessToken"?: string;
  "refreshToken"?: string;
  "accessTokenExpiresAt"?: unknown;
};
    output: {
  "success": boolean;
};
  };
  '/auth/web-handoff/redeem': {
    input: components['schemas']['GenericObject'];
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
  '/me/devices/:deviceId': {
    input: {
  "deviceId": string;
};
    output: components['schemas']['GenericObject'];
  };
  '/me/export': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/me/folder-sync/changed': {
    input: {};
    output: unknown;
  };
  '/me/logout': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/me/passkeys': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/me/passkeys/disable': {
    input: Record<string, unknown>;
    output: components['schemas']['GenericObject'];
  };
  '/me/passkeys/enroll': {
    input: Record<string, unknown>;
    output: components['schemas']['GenericObject'];
  };
  '/me/push/attention': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/me/push/devices': {
    input: {
  "recipientEmail"?: string;
} | components['schemas']['PublicApiPushDeviceRegistrationRequest'];
    output: components['schemas']['GenericObject'] | components['schemas']['PublicApiPushDeviceRegistrationResponse'];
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
  '/me/push/notifications': {
    input: {
  "limit"?: number;
  "scope"?: "participants" | "all";
  "before"?: string;
};
    output: components['schemas']['GenericObject'];
  };
  '/me/push/notifications/latest': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/me/push/notifications/provider-accounts-changed': {
    input: {};
    output: unknown;
  };
  '/me/push/notifications/stream': {
    input: {
  "after"?: string;
};
    output: unknown;
  };
  '/me/push/preferences': {
    input: {} | components['schemas']['PublicApiPushNotificationPreferencesUpdateRequest'];
    output: components['schemas']['PublicApiPushNotificationPreferencesResponse'];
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
  '/me/session/confirm': {
    input: Record<string, unknown>;
    output: {
  "confirmed": boolean;
};
  };
  '/me/sessions': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/me/sessions/logout': {
    input: {};
    output: components['schemas']['GenericObject'];
  };
  '/me/web-handoff': {
    input: components['schemas']['GenericObject'];
    output: components['schemas']['GenericObject'];
  };
  '/me/web-handoff/:ticket': {
    input: {
  "ticket": string;
};
    output: components['schemas']['GenericObject'];
  };
  '/remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/agents/:employeeId/orchestration': {
    input: {
  "deviceId": string;
  "sessionId": string;
  "employeeId": string;
};
    output: components['schemas']['RemoteDesktopRealtimeOrchestrationResponse'];
  };
  '/remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/sessions': {
    input: {
  "deviceId": string;
  "sessionId": string;
} & components['schemas']['RemoteDesktopRealtimeCreateSessionRequest'];
    output: components['schemas']['RemoteDesktopRealtimeCreateSessionResponse'];
  };
  '/remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId': {
    input: {
  "deviceId": string;
  "sessionId": string;
  "realtimeSessionId": string;
};
    output: components['schemas']['RemoteDesktopRealtimeCloseSessionResponse'];
  };
  '/remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/datachannels': {
    input: {
  "deviceId": string;
  "sessionId": string;
  "realtimeSessionId": string;
} & components['schemas']['RemoteDesktopRealtimeDataChannelsRequest'];
    output: components['schemas']['RemoteDesktopRealtimeDataChannelsResponse'];
  };
  '/remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/datachannels/close': {
    input: {
  "deviceId": string;
  "sessionId": string;
  "realtimeSessionId": string;
} & components['schemas']['RemoteDesktopRealtimeCloseDataChannelsRequest'];
    output: components['schemas']['RemoteDesktopRealtimeDataChannelsResponse'];
  };
  '/remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/datachannels/establish': {
    input: {
  "deviceId": string;
  "sessionId": string;
  "realtimeSessionId": string;
} & components['schemas']['RemoteDesktopRealtimeEstablishDataChannelRequest'];
    output: components['schemas']['RemoteDesktopRealtimeEstablishDataChannelResponse'];
  };
  '/remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/datachannels/update': {
    input: {
  "deviceId": string;
  "sessionId": string;
  "realtimeSessionId": string;
} & components['schemas']['RemoteDesktopRealtimeDataChannelsRequest'];
    output: components['schemas']['RemoteDesktopRealtimeDataChannelsResponse'];
  };
  '/remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/renegotiate': {
    input: {
  "deviceId": string;
  "sessionId": string;
  "realtimeSessionId": string;
} & components['schemas']['RemoteDesktopRealtimeRenegotiateRequest'];
    output: components['schemas']['RemoteDesktopRealtimeRenegotiateResponse'];
  };
  '/remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/tracks': {
    input: {
  "deviceId": string;
  "sessionId": string;
  "realtimeSessionId": string;
} & components['schemas']['RemoteDesktopRealtimeTracksRequest'];
    output: components['schemas']['RemoteDesktopRealtimeTracksResponse'];
  };
  '/remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/tracks/close': {
    input: {
  "deviceId": string;
  "sessionId": string;
  "realtimeSessionId": string;
} & components['schemas']['RemoteDesktopRealtimeCloseTracksRequest'];
    output: components['schemas']['RemoteDesktopRealtimeTracksResponse'];
  };
  '/remote-access/api/pipelines': {
    input: {
  "deviceId": string;
};
    output: {
  "_aglitEncrypted": true;
  "algorithm": "AES-256-GCM";
  "nonce": string;
  "ciphertext": string;
};
  };
  '/remote-access/api/webrtc/turn-credentials': {
    input: {
  "deviceId": string;
};
    output: {
  "iceServers": {
  "urls": string[];
  "username": string;
  "credential": string;
}[];
  "ttlSeconds"?: number;
  "configured": boolean;
};
  };
  '/users/me/remote-pipeline-devices': {
    input: {};
    output: components['schemas']['RemotePipelineCatalog'];
  };
}

export type GeneratedPublicApiRouteSpec = {
  pathTemplate: string;
  method: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  methods: Array<'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'>;
  target: 'api' | 'root';
  responseKind: 'json' | 'arrayBuffer' | 'text' | 'void';
  requestBodyKeys: readonly string[] | null;
};

export const GENERATED_PUBLIC_API_ROUTE_SPECS = {
  '/_sites/context': {
    pathTemplate: '/_sites/context',
    method: 'GET',
    methods: ["GET"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/companies/email-access': {
    pathTemplate: '/companies/email-access',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: ["email"],
  },
  '/companies/join-options': {
    pathTemplate: '/companies/join-options',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/companies/join-requests': {
    pathTemplate: '/companies/join-requests',
    method: 'GET',
    methods: ["GET","POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/companies/join-requests/:requestId/approve': {
    pathTemplate: '/companies/join-requests/:requestId/approve',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/companies/join-requests/:requestId/reject': {
    pathTemplate: '/companies/join-requests/:requestId/reject',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/companies/join-requests/pending': {
    pathTemplate: '/companies/join-requests/pending',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/companies/me/roles': {
    pathTemplate: '/companies/me/roles',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/companies/me/team-invitations': {
    pathTemplate: '/companies/me/team-invitations',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/companies/members': {
    pathTemplate: '/companies/members',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/companies/teams/:teamId/accept': {
    pathTemplate: '/companies/teams/:teamId/accept',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: ["expectedRevision"],
  },
  '/companies/teams/:teamId/access': {
    pathTemplate: '/companies/teams/:teamId/access',
    method: 'GET',
    methods: ["GET","POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/companies/teams/:teamId/autopilot-request': {
    pathTemplate: '/companies/teams/:teamId/autopilot-request',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: ["enabled","expectedRevision"],
  },
  '/companies/teams/:teamId/invitation': {
    pathTemplate: '/companies/teams/:teamId/invitation',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/companies/teams/:teamId/invite-link-request': {
    pathTemplate: '/companies/teams/:teamId/invite-link-request',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: ["enabled","patterns","role","expectedRevision"],
  },
  '/companies/teams/:teamId/reject': {
    pathTemplate: '/companies/teams/:teamId/reject',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/companies/teams/:teamId/task-ids': {
    pathTemplate: '/companies/teams/:teamId/task-ids',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: ["action","prefix","expectedRevision","taskId"],
  },
  '/companies/teams/:teamId/task-slots': {
    pathTemplate: '/companies/teams/:teamId/task-slots',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: ["action","originalBinding","binding","explicitLimits","cursor","teamConcurrencyId","employeeConcurrencyId","employeeId","teamMaxConcurrency","employeeMaxConcurrency","permit"],
  },
  '/companies/teams/:teamId/voice-preference': {
    pathTemplate: '/companies/teams/:teamId/voice-preference',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: ["action","realtimeVoice"],
  },
  '/demo-requests': {
    pathTemplate: '/demo-requests',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: ["email","requestType"],
  },
  '/device-recovery/poll': {
    pathTemplate: '/device-recovery/poll',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: [],
  },
  '/device-recovery/restarts': {
    pathTemplate: '/device-recovery/restarts',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: ["employee_id","request_id"],
  },
  '/device-recovery/result': {
    pathTemplate: '/device-recovery/result',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: ["request_id","status"],
  },
  '/devices/heartbeat': {
    pathTemplate: '/devices/heartbeat',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: ["attachedDevices","platform","specs","runtimeStatus"],
  },
  '/devices/relay': {
    pathTemplate: '/devices/relay',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/downloads/customer/mac': {
    pathTemplate: '/downloads/customer/mac',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/downloads/customer/mac/factories/:archiveName': {
    pathTemplate: '/downloads/customer/mac/factories/:archiveName',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/downloads/customer/mac/versions/:version/assets/:assetName': {
    pathTemplate: '/downloads/customer/mac/versions/:version/assets/:assetName',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/downloads/customer/windows': {
    pathTemplate: '/downloads/customer/windows',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/downloads/customer/windows/versions/:version/assets/:assetName': {
    pathTemplate: '/downloads/customer/windows/versions/:version/assets/:assetName',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/models/:proxyPath': {
    pathTemplate: '/models/:proxyPath',
    method: 'GET',
    methods: ["DELETE","GET","PATCH","POST","PUT"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/models/backend-api/aura/identity': {
    pathTemplate: '/models/backend-api/aura/identity',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/models/backend-api/aura/site_status': {
    pathTemplate: '/models/backend-api/aura/site_status',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/models/voice/realtime': {
    pathTemplate: '/models/voice/realtime',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: ["sdp","voice"],
  },
  '/pipeline': {
    pathTemplate: '/pipeline',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/pipeline/archived-history': {
    pathTemplate: '/pipeline/archived-history',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/pipeline/commands': {
    pathTemplate: '/pipeline/commands',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/pipeline/commits': {
    pathTemplate: '/pipeline/commits',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/pipeline/controls': {
    pathTemplate: '/pipeline/controls',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/pipeline/native-recovery-capabilities': {
    pathTemplate: '/pipeline/native-recovery-capabilities',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/pipeline/package-cd': {
    pathTemplate: '/pipeline/package-cd',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/pipeline/package-cd/build-current': {
    pathTemplate: '/pipeline/package-cd/build-current',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/pipeline/package-cd/gates': {
    pathTemplate: '/pipeline/package-cd/gates',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/pipeline/package-cd/recovery': {
    pathTemplate: '/pipeline/package-cd/recovery',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/pipeline/package-cd/runners/eglit/execution': {
    pathTemplate: '/pipeline/package-cd/runners/eglit/execution',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/pipeline/package-cd/runners/eglit/gates': {
    pathTemplate: '/pipeline/package-cd/runners/eglit/gates',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/pipeline/package-cd/runners/eglit/logs': {
    pathTemplate: '/pipeline/package-cd/runners/eglit/logs',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/pipeline/package-cd/runners/eglit/recovery': {
    pathTemplate: '/pipeline/package-cd/runners/eglit/recovery',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/pipeline/package-cd/runners/eglit/report': {
    pathTemplate: '/pipeline/package-cd/runners/eglit/report',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/pipeline/pipelines': {
    pathTemplate: '/pipeline/pipelines',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/pipeline/retirement-archive': {
    pathTemplate: '/pipeline/retirement-archive',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/pipeline/runner': {
    pathTemplate: '/pipeline/runner',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/pipeline/runner/connection': {
    pathTemplate: '/pipeline/runner/connection',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/pipeline/runs': {
    pathTemplate: '/pipeline/runs',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/pipeline/runs/:runId': {
    pathTemplate: '/pipeline/runs/:runId',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/pipeline/runs/:runId/steps/:attemptId/logs': {
    pathTemplate: '/pipeline/runs/:runId/steps/:attemptId/logs',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/pipeline/service-controls': {
    pathTemplate: '/pipeline/service-controls',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/pipeline/service-status': {
    pathTemplate: '/pipeline/service-status',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/pipeline/store-review-note': {
    pathTemplate: '/pipeline/store-review-note',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/pipeline/workflow-history': {
    pathTemplate: '/pipeline/workflow-history',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/subdomains/device-health': {
    pathTemplate: '/subdomains/device-health',
    method: 'GET',
    methods: ["GET","POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/subdomains/register-device': {
    pathTemplate: '/subdomains/register-device',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: ["publicKey","fingerprint","signature","timestamp","allowedAgents","deviceTunnel","mcpServerInfo"],
  },
  '/subscriptions/access': {
    pathTemplate: '/subscriptions/access',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/subscriptions/cancel': {
    pathTemplate: '/subscriptions/cancel',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/subscriptions/checkout': {
    pathTemplate: '/subscriptions/checkout',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: [],
  },
  '/subscriptions/mac/verify': {
    pathTemplate: '/subscriptions/mac/verify',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: ["purchaseId"],
  },
  '/subscriptions/mobile': {
    pathTemplate: '/subscriptions/mobile',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/subscriptions/mobile/verify': {
    pathTemplate: '/subscriptions/mobile/verify',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: ["store","purchaseId"],
  },
  '/subscriptions/portal': {
    pathTemplate: '/subscriptions/portal',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: [],
  },
  '/subscriptions/receipts': {
    pathTemplate: '/subscriptions/receipts',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/subscriptions/status': {
    pathTemplate: '/subscriptions/status',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/subscriptions/upgrade': {
    pathTemplate: '/subscriptions/upgrade',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/subscriptions/windows/session': {
    pathTemplate: '/subscriptions/windows/session',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/subscriptions/windows/verify': {
    pathTemplate: '/subscriptions/windows/verify',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: ["storeKey"],
  },
  '/team/access': {
    pathTemplate: '/team/access',
    method: 'GET',
    methods: ["GET","POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/team/account-pool': {
    pathTemplate: '/team/account-pool',
    method: 'GET',
    methods: ["GET","POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/team/computer-transfer': {
    pathTemplate: '/team/computer-transfer',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: ["action","requestId","sourceTeamId","targetTeamId","deviceId","publicKey","signature","recipientEmail","fingerprint","leaveSourceWithoutManager","teamId"],
  },
  '/team/enrollment': {
    pathTemplate: '/team/enrollment',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: ["teamId"],
  },
  '/team/membership': {
    pathTemplate: '/team/membership',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: ["action","teamId","expectedRevision"],
  },
  '/team/owner': {
    pathTemplate: '/team/owner',
    method: 'GET',
    methods: ["GET","POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/team/retire': {
    pathTemplate: '/team/retire',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: ["teamId","expectedRevision"],
  },
  '/team/sessions': {
    pathTemplate: '/team/sessions',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/team/setup': {
    pathTemplate: '/team/setup',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: ["requestId","teamId","companyId","teamName","managerEmployeeId","managerDeviceId","deviceIds"],
  },
  '/team/squads': {
    pathTemplate: '/team/squads',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: ["action","teamId","expectedRevision","squadId","name","memberEmails"],
  },
  '/users/auth/passkeys/complete': {
    pathTemplate: '/users/auth/passkeys/complete',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: ["ticket"],
  },
  '/users/auth/passkeys/options': {
    pathTemplate: '/users/auth/passkeys/options',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: ["ticket"],
  },
  '/users/auth/passkeys/page': {
    pathTemplate: '/users/auth/passkeys/page',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'text',
    requestBodyKeys: null,
  },
  '/users/auth/passkeys/verify': {
    pathTemplate: '/users/auth/passkeys/verify',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: ["ticket","credential"],
  },
  '/users/auth/web-handoff/redeem': {
    pathTemplate: '/users/auth/web-handoff/redeem',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: [],
  },
  '/users/create-with-oauth': {
    pathTemplate: '/users/create-with-oauth',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: ["signupDeclaration","computerId","connectGoogleWorkspace","provider","authorizationCode","accessToken","loginIdentityToken","redirectUri","oauthClientId","oauthCredentialSource","identityToken","firstName","lastName","oauthToken","oauthVerifier","oauthTokenSecret","codeVerifier"],
  },
  '/users/me': {
    pathTemplate: '/users/me',
    method: 'GET',
    methods: ["DELETE","GET","PUT"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/users/me/chat-stars': {
    pathTemplate: '/users/me/chat-stars',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/users/me/delete-account': {
    pathTemplate: '/users/me/delete-account',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/users/me/demo-eligibility': {
    pathTemplate: '/users/me/demo-eligibility',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/users/me/devices': {
    pathTemplate: '/users/me/devices',
    method: 'GET',
    methods: ["GET","POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/users/me/devices/:deviceId': {
    pathTemplate: '/users/me/devices/:deviceId',
    method: 'DELETE',
    methods: ["DELETE"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/users/me/devices/:deviceId/heartbeat': {
    pathTemplate: '/users/me/devices/:deviceId/heartbeat',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: ["attachedDevices","platform","specs","runtimeStatus"],
  },
  '/users/me/export': {
    pathTemplate: '/users/me/export',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/users/me/folder-sync/changed': {
    pathTemplate: '/users/me/folder-sync/changed',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/users/me/logout': {
    pathTemplate: '/users/me/logout',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/users/me/new-chat-project/:employeeId': {
    pathTemplate: '/users/me/new-chat-project/:employeeId',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/users/me/new-chat-project/:employeeId/use': {
    pathTemplate: '/users/me/new-chat-project/:employeeId/use',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: ["projectId","projectName"],
  },
  '/users/me/oauth/google/mailbox': {
    pathTemplate: '/users/me/oauth/google/mailbox',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: ["oauthClientId","authorizationCode","redirectUri","refreshToken","email"],
  },
  '/users/me/opened-chats': {
    pathTemplate: '/users/me/opened-chats',
    method: 'GET',
    methods: ["GET","PUT"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/users/me/passkeys': {
    pathTemplate: '/users/me/passkeys',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/users/me/passkeys/disable': {
    pathTemplate: '/users/me/passkeys/disable',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: [],
  },
  '/users/me/passkeys/enroll': {
    pathTemplate: '/users/me/passkeys/enroll',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: [],
  },
  '/users/me/project-devices/:deviceId': {
    pathTemplate: '/users/me/project-devices/:deviceId',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/users/me/push/attention': {
    pathTemplate: '/users/me/push/attention',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: ["recipientEmails","attention"],
  },
  '/users/me/push/devices': {
    pathTemplate: '/users/me/push/devices',
    method: 'GET',
    methods: ["GET","POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/users/me/push/devices/:deviceId': {
    pathTemplate: '/users/me/push/devices/:deviceId',
    method: 'DELETE',
    methods: ["DELETE"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/users/me/push/diagnostic': {
    pathTemplate: '/users/me/push/diagnostic',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/users/me/push/notifications': {
    pathTemplate: '/users/me/push/notifications',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/users/me/push/notifications/latest': {
    pathTemplate: '/users/me/push/notifications/latest',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/users/me/push/notifications/provider-accounts-changed': {
    pathTemplate: '/users/me/push/notifications/provider-accounts-changed',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/users/me/push/notifications/stream': {
    pathTemplate: '/users/me/push/notifications/stream',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'text',
    requestBodyKeys: null,
  },
  '/users/me/push/preferences': {
    pathTemplate: '/users/me/push/preferences',
    method: 'GET',
    methods: ["GET","PUT"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/users/me/push/send': {
    pathTemplate: '/users/me/push/send',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/users/me/push/webpush-config': {
    pathTemplate: '/users/me/push/webpush-config',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/users/me/session-transfer': {
    pathTemplate: '/users/me/session-transfer',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/users/me/session/confirm': {
    pathTemplate: '/users/me/session/confirm',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: [],
  },
  '/users/me/sessions': {
    pathTemplate: '/users/me/sessions',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/users/me/sessions/logout': {
    pathTemplate: '/users/me/sessions/logout',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: ["targetSessionId","scope"],
  },
  '/users/me/web-handoff': {
    pathTemplate: '/users/me/web-handoff',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: [],
  },
  '/users/me/web-handoff/:ticket': {
    pathTemplate: '/users/me/web-handoff/:ticket',
    method: 'DELETE',
    methods: ["DELETE"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/users/oauth/meta/exchange': {
    pathTemplate: '/users/oauth/meta/exchange',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/users/oauth/microsoft/client-config': {
    pathTemplate: '/users/oauth/microsoft/client-config',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/users/oauth/x/client-config': {
    pathTemplate: '/users/oauth/x/client-config',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/users/oauth/x/request-token': {
    pathTemplate: '/users/oauth/x/request-token',
    method: 'GET',
    methods: ["GET"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/users/refresh-token': {
    pathTemplate: '/users/refresh-token',
    method: 'POST',
    methods: ["POST"],
    target: 'api',
    responseKind: 'json',
    requestBodyKeys: ["refreshToken","provider","userEmail","oauthClientId","oauthCredentialSource"],
  },
  '/auth/email/demo-eligibility': {
    pathTemplate: '/auth/email/demo-eligibility',
    method: 'POST',
    methods: ["POST"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: ["email"],
  },
  '/auth/email/request-code': {
    pathTemplate: '/auth/email/request-code',
    method: 'POST',
    methods: ["POST"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: ["email"],
  },
  '/auth/email/verify-code': {
    pathTemplate: '/auth/email/verify-code',
    method: 'POST',
    methods: ["POST"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: ["signupDeclaration","computerId","email","code"],
  },
  '/auth/native/browser-session': {
    pathTemplate: '/auth/native/browser-session',
    method: 'POST',
    methods: ["POST"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/auth/native/exchange': {
    pathTemplate: '/auth/native/exchange',
    method: 'POST',
    methods: ["POST"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: ["requestId","codeVerifier"],
  },
  '/auth/native/start': {
    pathTemplate: '/auth/native/start',
    method: 'POST',
    methods: ["POST"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: ["providerId","codeChallenge","browserSession","computerId"],
  },
  '/auth/passkeys/complete': {
    pathTemplate: '/auth/passkeys/complete',
    method: 'POST',
    methods: ["POST"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: ["ticket"],
  },
  '/auth/passkeys/options': {
    pathTemplate: '/auth/passkeys/options',
    method: 'POST',
    methods: ["POST"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: ["ticket"],
  },
  '/auth/passkeys/page': {
    pathTemplate: '/auth/passkeys/page',
    method: 'GET',
    methods: ["GET"],
    target: 'root',
    responseKind: 'text',
    requestBodyKeys: null,
  },
  '/auth/passkeys/verify': {
    pathTemplate: '/auth/passkeys/verify',
    method: 'POST',
    methods: ["POST"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: ["ticket","credential"],
  },
  '/auth/providers': {
    pathTemplate: '/auth/providers',
    method: 'GET',
    methods: ["GET"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/auth/providers/:providerId/callback': {
    pathTemplate: '/auth/providers/:providerId/callback',
    method: 'GET',
    methods: ["GET"],
    target: 'root',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/auth/providers/:providerId/link': {
    pathTemplate: '/auth/providers/:providerId/link',
    method: 'GET',
    methods: ["GET","POST"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/auth/providers/:providerId/start': {
    pathTemplate: '/auth/providers/:providerId/start',
    method: 'GET',
    methods: ["GET","POST"],
    target: 'root',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/auth/session/sync': {
    pathTemplate: '/auth/session/sync',
    method: 'POST',
    methods: ["POST"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: ["sessionId","csrfToken","accessToken","refreshToken","accessTokenExpiresAt"],
  },
  '/auth/web-handoff/redeem': {
    pathTemplate: '/auth/web-handoff/redeem',
    method: 'POST',
    methods: ["POST"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: [],
  },
  '/me/delete-account': {
    pathTemplate: '/me/delete-account',
    method: 'POST',
    methods: ["POST"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/me/demo-eligibility': {
    pathTemplate: '/me/demo-eligibility',
    method: 'GET',
    methods: ["GET"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/me/devices/:deviceId': {
    pathTemplate: '/me/devices/:deviceId',
    method: 'DELETE',
    methods: ["DELETE"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/me/export': {
    pathTemplate: '/me/export',
    method: 'GET',
    methods: ["GET"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/me/folder-sync/changed': {
    pathTemplate: '/me/folder-sync/changed',
    method: 'POST',
    methods: ["POST"],
    target: 'root',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/me/logout': {
    pathTemplate: '/me/logout',
    method: 'POST',
    methods: ["POST"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/me/passkeys': {
    pathTemplate: '/me/passkeys',
    method: 'GET',
    methods: ["GET"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/me/passkeys/disable': {
    pathTemplate: '/me/passkeys/disable',
    method: 'POST',
    methods: ["POST"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: [],
  },
  '/me/passkeys/enroll': {
    pathTemplate: '/me/passkeys/enroll',
    method: 'POST',
    methods: ["POST"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: [],
  },
  '/me/push/attention': {
    pathTemplate: '/me/push/attention',
    method: 'POST',
    methods: ["POST"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/me/push/devices': {
    pathTemplate: '/me/push/devices',
    method: 'GET',
    methods: ["GET","POST"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/me/push/devices/:deviceId': {
    pathTemplate: '/me/push/devices/:deviceId',
    method: 'DELETE',
    methods: ["DELETE"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/me/push/diagnostic': {
    pathTemplate: '/me/push/diagnostic',
    method: 'POST',
    methods: ["POST"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/me/push/notifications': {
    pathTemplate: '/me/push/notifications',
    method: 'GET',
    methods: ["GET"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/me/push/notifications/latest': {
    pathTemplate: '/me/push/notifications/latest',
    method: 'GET',
    methods: ["GET"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/me/push/notifications/provider-accounts-changed': {
    pathTemplate: '/me/push/notifications/provider-accounts-changed',
    method: 'POST',
    methods: ["POST"],
    target: 'root',
    responseKind: 'void',
    requestBodyKeys: null,
  },
  '/me/push/notifications/stream': {
    pathTemplate: '/me/push/notifications/stream',
    method: 'GET',
    methods: ["GET"],
    target: 'root',
    responseKind: 'text',
    requestBodyKeys: null,
  },
  '/me/push/preferences': {
    pathTemplate: '/me/push/preferences',
    method: 'GET',
    methods: ["GET","PUT"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/me/push/send': {
    pathTemplate: '/me/push/send',
    method: 'POST',
    methods: ["POST"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/me/push/webpush-config': {
    pathTemplate: '/me/push/webpush-config',
    method: 'GET',
    methods: ["GET"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/me/session-transfer': {
    pathTemplate: '/me/session-transfer',
    method: 'GET',
    methods: ["GET"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/me/session/confirm': {
    pathTemplate: '/me/session/confirm',
    method: 'POST',
    methods: ["POST"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: [],
  },
  '/me/sessions': {
    pathTemplate: '/me/sessions',
    method: 'GET',
    methods: ["GET"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/me/sessions/logout': {
    pathTemplate: '/me/sessions/logout',
    method: 'POST',
    methods: ["POST"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/me/web-handoff': {
    pathTemplate: '/me/web-handoff',
    method: 'POST',
    methods: ["POST"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: [],
  },
  '/me/web-handoff/:ticket': {
    pathTemplate: '/me/web-handoff/:ticket',
    method: 'DELETE',
    methods: ["DELETE"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/agents/:employeeId/orchestration': {
    pathTemplate: '/remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/agents/:employeeId/orchestration',
    method: 'GET',
    methods: ["GET"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/sessions': {
    pathTemplate: '/remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/sessions',
    method: 'POST',
    methods: ["POST"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: ["employeeId","inputChannelMode","participantRole","streamId","sessionPurpose","realtimeSessionId","tracks"],
  },
  '/remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId': {
    pathTemplate: '/remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId',
    method: 'DELETE',
    methods: ["DELETE"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/datachannels': {
    pathTemplate: '/remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/datachannels',
    method: 'POST',
    methods: ["POST"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: ["dataChannels"],
  },
  '/remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/datachannels/close': {
    pathTemplate: '/remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/datachannels/close',
    method: 'PUT',
    methods: ["PUT"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: ["dataChannels"],
  },
  '/remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/datachannels/establish': {
    pathTemplate: '/remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/datachannels/establish',
    method: 'POST',
    methods: ["POST"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: ["sessionDescription"],
  },
  '/remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/datachannels/update': {
    pathTemplate: '/remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/datachannels/update',
    method: 'PUT',
    methods: ["PUT"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: ["dataChannels"],
  },
  '/remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/renegotiate': {
    pathTemplate: '/remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/renegotiate',
    method: 'PUT',
    methods: ["PUT"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: ["sessionDescription"],
  },
  '/remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/tracks': {
    pathTemplate: '/remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/tracks',
    method: 'POST',
    methods: ["POST"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: ["sessionDescription","tracks"],
  },
  '/remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/tracks/close': {
    pathTemplate: '/remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/tracks/close',
    method: 'PUT',
    methods: ["PUT"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: ["sessionDescription","tracks","force"],
  },
  '/remote-access/api/pipelines': {
    pathTemplate: '/remote-access/api/pipelines',
    method: 'GET',
    methods: ["GET"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/remote-access/api/webrtc/turn-credentials': {
    pathTemplate: '/remote-access/api/webrtc/turn-credentials',
    method: 'GET',
    methods: ["GET"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: null,
  },
  '/users/me/remote-pipeline-devices': {
    pathTemplate: '/users/me/remote-pipeline-devices',
    method: 'GET',
    methods: ["GET"],
    target: 'root',
    responseKind: 'json',
    requestBodyKeys: null,
  },
} as const satisfies Record<keyof GeneratedPublicApiRoutes, GeneratedPublicApiRouteSpec>;
