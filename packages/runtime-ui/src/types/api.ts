import type { components } from '@aglit-ai/types';

export type ApiAgent = components['schemas']['Agent'];
export type ApiAgentMemoriesResponse = components['schemas']['AgentMemoriesResponse'];
export type ApiKey = components['schemas']['ApiKey'];
export type ApiCreateAgentRequest = components['schemas']['CreateAgentRequest'];
export type ApiUpdateAgentRequest = components['schemas']['UpdateAgentRequest'];

// Tool Provider types
export type ApiToolProvider = components['schemas']['ToolProvider'];
export type ApiToolProviderStatusSummary = components['schemas']['ToolProviderStatusSummary'];
export type ApiMCPTool = components['schemas']['MCPTool'];

// OAuth types
export type ApiOAuthUser = components['schemas']['OAuthUser'];
export type ApiOAuthUserResponse = components['schemas']['OAuthUserResponse'];
export type ApiOAuthAuthUrlResponse = components['schemas']['OAuthAuthUrlResponse'];

// Subscription types
export type ApiSubscriptionStatusResponse = components['schemas']['SubscriptionStatusResponse'];
export type ApiSubscriptionReceiptsResponse = components['schemas']['SubscriptionReceiptsResponse'];
export type ApiSubscriptionReceipt = components['schemas']['SubscriptionReceipt'];
