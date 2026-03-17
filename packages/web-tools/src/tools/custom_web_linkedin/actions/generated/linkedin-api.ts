import type { GeneratedActionContext, GeneratedActionResult } from './types';
import {
  type ApiAttemptResult,
  type LinkedinAction,
  LINKEDIN_BASE_URL,
  OAUTH_BROWSER_TOOL_HINT,
  openLinkedinOauthAssistTab,
  toFiniteNumber,
  toNonEmptyString,
} from './shared';

type LinkedinUserProfile = {
  memberId: string;
  authorUrn: string;
  name?: string;
};

type LinkedinPostRecord = {
  entityUrn: string;
  activityUrn?: string;
  authorUrn?: string;
  commentary?: string;
  permalink?: string;
  publishedAt?: number;
  visibility?: string;
};

class LinkedinRestClient {
  private readonly defaultVersion: string;

  constructor(private readonly accessToken: string) {
    this.defaultVersion =
      toNonEmptyString(process.env.LINKEDIN_API_VERSION) ||
      toNonEmptyString(process.env.AGLIT_LINKEDIN_API_VERSION) ||
      '202503';
  }

  async getJson(url: string, extraHeaders: Record<string, string> = {}): Promise<any> {
    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        'X-Restli-Protocol-Version': '2.0.0',
        'Linkedin-Version': this.defaultVersion,
        ...extraHeaders,
      },
    });

    const raw = await response.text();
    let payload: any = {};
    try {
      payload = raw ? JSON.parse(raw) : {};
    } catch {
      payload = { raw };
    }

    if (!response.ok) {
      const message =
        toNonEmptyString(payload?.message) ||
        toNonEmptyString(payload?.error_description) ||
        toNonEmptyString(payload?.serviceErrorCode) ||
        `LinkedIn API request failed (${response.status})`;
      throw new Error(message);
    }

    return payload;
  }
}

class LinkedinIdentityService {
  constructor(private readonly client: LinkedinRestClient) {}

  async getAuthenticatedProfile(): Promise<LinkedinUserProfile> {
    const userInfo = await this.client.getJson('https://api.linkedin.com/v2/userinfo', {
      Accept: 'application/json',
    });
    const memberId = toNonEmptyString(userInfo?.sub);
    if (!memberId) {
      throw new Error('linkedin_userinfo_missing_sub');
    }
    return {
      memberId,
      authorUrn: `urn:li:person:${memberId}`,
      name: toNonEmptyString(userInfo?.name),
    };
  }
}

class LinkedinPostRecordFactory {
  createList(rawPayload: any): LinkedinPostRecord[] {
    const elements = Array.isArray(rawPayload?.elements)
      ? rawPayload.elements
      : Array.isArray(rawPayload?.data)
        ? rawPayload.data
        : [];
    return elements
      .map((entry: unknown) => this.createRecord(entry))
      .filter((entry: LinkedinPostRecord | null): entry is LinkedinPostRecord => entry !== null);
  }

  createRecord(entry: unknown): LinkedinPostRecord | null {
    const record = (entry ?? {}) as Record<string, unknown>;
    const entityUrn = toNonEmptyString(record.id) || toNonEmptyString(record.entityUrn);
    if (!entityUrn) {
      return null;
    }

    const shareContent = (record.specificContent as Record<string, unknown> | undefined)?.[
      'com.linkedin.ugc.ShareContent'
    ] as Record<string, unknown> | undefined;
    const shareCommentary = shareContent?.shareCommentary as Record<string, unknown> | undefined;
    const commentary =
      toNonEmptyString(record.commentary) ||
      toNonEmptyString(record.text) ||
      toNonEmptyString((record.commentary as Record<string, unknown> | undefined)?.text) ||
      toNonEmptyString(shareCommentary?.text);

    const activityUrn =
      toNonEmptyString(record.activity) ||
      toNonEmptyString(record.activityUrn) ||
      this.extractActivityUrn(entityUrn);

    const publishedAt = this.resolvePublishedAt(record);
    const permalink =
      toNonEmptyString(record.permalink) ||
      (activityUrn
        ? `${LINKEDIN_BASE_URL}/feed/update/${encodeURIComponent(activityUrn)}/`
        : undefined);

    return {
      entityUrn,
      activityUrn,
      authorUrn: toNonEmptyString(record.author),
      commentary,
      permalink,
      publishedAt,
      visibility: toNonEmptyString(record.visibility),
    };
  }

  private extractActivityUrn(entityUrn: string): string | undefined {
    const activityId = entityUrn.match(/(\d{6,})$/)?.[1];
    return activityId ? `urn:li:activity:${activityId}` : undefined;
  }

  private resolvePublishedAt(entry: any): number | undefined {
    const candidates = [
      entry?.publishedAt,
      entry?.lastModifiedAt,
      entry?.createdAt,
      entry?.created?.time,
      entry?.firstPublishedAt,
      entry?.lifecycleStateInfo?.createdAt,
    ];
    for (const candidate of candidates) {
      const numeric = toFiniteNumber(candidate);
      if (numeric !== undefined) {
        return numeric;
      }
    }
    return undefined;
  }
}

class LinkedinPostsService {
  private readonly recordFactory = new LinkedinPostRecordFactory();

  constructor(private readonly client: LinkedinRestClient) {}

  async listPostsForAuthor(authorUrn: string, maxResults: number): Promise<LinkedinPostRecord[]> {
    try {
      const restUrl = new URL('https://api.linkedin.com/rest/posts');
      restUrl.searchParams.set('q', 'author');
      restUrl.searchParams.set('author', authorUrn);
      restUrl.searchParams.set('count', String(maxResults));
      const payload = await this.client.getJson(restUrl.toString(), { Accept: 'application/json' });
      const records = this.recordFactory.createList(payload);
      if (records.length > 0) {
        return records;
      }
    } catch {
      // Fall back to v2 UGC posts.
    }

    const ugcUrl = new URL('https://api.linkedin.com/v2/ugcPosts');
    ugcUrl.searchParams.set('q', 'authors');
    ugcUrl.searchParams.set('authors', `List(${authorUrn})`);
    ugcUrl.searchParams.set('count', String(maxResults));
    const payload = await this.client.getJson(ugcUrl.toString(), { Accept: 'application/json' });
    return this.recordFactory.createList(payload);
  }
}

class LinkedinApiActionRunner {
  private readonly client: LinkedinRestClient | null;
  private readonly identityService: LinkedinIdentityService | null;
  private readonly postsService: LinkedinPostsService | null;
  private readonly action: LinkedinAction;
  private readonly maxResults: number;

  constructor(private readonly context: GeneratedActionContext) {
    const accessToken = this.resolveAccessToken(context.input);
    this.client = accessToken ? new LinkedinRestClient(accessToken) : null;
    this.identityService = this.client ? new LinkedinIdentityService(this.client) : null;
    this.postsService = this.client ? new LinkedinPostsService(this.client) : null;
    this.action = context.action as LinkedinAction;
    this.maxResults = this.resolveMaxResults();
  }

  async attempt(): Promise<ApiAttemptResult> {
    if (this.action === 'view_feed') {
      return await this.attemptViewFeed();
    }
    if (this.action === 'view_post') {
      return await this.attemptViewPost();
    }
    if (this.action === 'view_messages' || this.action === 'send_message') {
      return {
        handled: false,
        unavailableReason: 'linkedin_member_messaging_api_not_available_for_this_tool_contract',
      };
    }
    return { handled: false };
  }

  private resolveAccessToken(input: Record<string, unknown>): string | undefined {
    return (
      toNonEmptyString(input.accessToken) ||
      toNonEmptyString(input.linkedinAccessToken) ||
      toNonEmptyString(process.env.LINKEDIN_ACCESS_TOKEN) ||
      toNonEmptyString(process.env.AGLIT_LINKEDIN_ACCESS_TOKEN)
    );
  }

  private resolveMaxResults(): number {
    const raw = toFiniteNumber(this.context.input.maxResults);
    return raw === undefined ? 10 : Math.max(1, Math.min(25, Math.floor(raw)));
  }

  private async attemptViewFeed(): Promise<ApiAttemptResult> {
    if (!this.identityService || !this.postsService) {
      return { handled: false, unavailableReason: 'linkedin_access_token_missing' };
    }

    try {
      const profile = await this.identityService.getAuthenticatedProfile();
      const posts = await this.postsService.listPostsForAuthor(profile.authorUrn, this.maxResults);
      return {
        handled: true,
        result: {
          success: true,
          action: this.action,
          appId: 'linkedin',
          data: {
            source: 'linkedin_api',
            profile,
            posts,
            count: posts.length,
          },
        },
      };
    } catch (error) {
      return {
        handled: false,
        unavailableReason: this.sanitizeApiError(error),
      };
    }
  }

  private async attemptViewPost(): Promise<ApiAttemptResult> {
    if (!this.identityService || !this.postsService) {
      return { handled: false, unavailableReason: 'linkedin_access_token_missing' };
    }

    const requestedActivityId = this.resolveRequestedActivityId(this.context.input);
    if (!requestedActivityId) {
      return {
        handled: false,
        unavailableReason: 'linkedin_post_identifier_missing_for_api_lookup',
      };
    }

    try {
      const profile = await this.identityService.getAuthenticatedProfile();
      const posts = await this.postsService.listPostsForAuthor(profile.authorUrn, this.maxResults);
      const post = posts.find(entry => this.matchesRequestedActivity(entry, requestedActivityId));
      if (!post) {
        return {
          handled: false,
          unavailableReason: 'linkedin_post_not_found_in_authenticated_member_feed',
        };
      }
      return {
        handled: true,
        result: {
          success: true,
          action: this.action,
          appId: 'linkedin',
          postId: requestedActivityId,
          postUrn: post.activityUrn ?? `urn:li:activity:${requestedActivityId}`,
          url: post.permalink,
          data: {
            source: 'linkedin_api',
            profile,
            post,
          },
        },
      };
    } catch (error) {
      return {
        handled: false,
        unavailableReason: this.sanitizeApiError(error),
      };
    }
  }

  private resolveRequestedActivityId(input: Record<string, unknown>): string | undefined {
    const explicitId = toNonEmptyString(input.postId);
    if (explicitId) {
      return explicitId;
    }

    const explicitUrn = toNonEmptyString(input.postUrn);
    if (explicitUrn) {
      return explicitUrn.match(/(\d{6,})$/)?.[1];
    }

    const postUrl = toNonEmptyString(input.postUrl);
    if (!postUrl) {
      return undefined;
    }
    try {
      const decoded = decodeURIComponent(postUrl);
      return (
        decoded.match(/urn:li:activity:(\d{6,})/i)?.[1] ||
        decoded.match(/activity[-:/](\d{6,})/i)?.[1] ||
        decoded.match(/(\d{6,})/i)?.[1]
      );
    } catch {
      return postUrl.match(/(\d{6,})/i)?.[1];
    }
  }

  private matchesRequestedActivity(post: LinkedinPostRecord, requestedActivityId: string): boolean {
    return (
      post.activityUrn?.endsWith(`:${requestedActivityId}`) === true ||
      post.entityUrn.endsWith(`:${requestedActivityId}`) ||
      post.permalink?.includes(requestedActivityId) === true
    );
  }

  private sanitizeApiError(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error || 'unknown_error');
    return message.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]');
  }
}

export const attemptLinkedinApiAction = async (
  context: GeneratedActionContext
): Promise<ApiAttemptResult> => {
  return await new LinkedinApiActionRunner(context).attempt();
};

export const buildLinkedinOauthRequiredResult = async (
  context: GeneratedActionContext,
  action: LinkedinAction,
  unavailableReason: string
): Promise<GeneratedActionResult> => {
  const oauthAssist = await openLinkedinOauthAssistTab(context);
  return {
    success: false,
    action,
    appId: 'linkedin',
    ...(oauthAssist.url ? { url: oauthAssist.url } : {}),
    ...(oauthAssist.title ? { title: oauthAssist.title } : {}),
    ...(oauthAssist.tabId ? { tabId: oauthAssist.tabId } : {}),
    error: `linkedin_api_unavailable:${unavailableReason}`,
    needsUserAction: true,
    reason: 'oauth_required',
    ready: false,
    data: {
      oauth_start_url: oauthAssist.oauthStartUrl,
      oauth_source: oauthAssist.oauthSource,
      oauth_tool_hint: OAUTH_BROWSER_TOOL_HINT,
      ...(oauthAssist.setupHint ? { oauth_setup_hint: oauthAssist.setupHint } : {}),
      ...(oauthAssist.setupReason ? { oauth_setup_reason: oauthAssist.setupReason } : {}),
      ...(oauthAssist.requiredEnv ? { oauth_required_env: oauthAssist.requiredEnv } : {}),
    },
  };
};
