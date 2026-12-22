import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import { localAppRequestHeaders } from '../../../shared-runtime/runtime';
import type { GeneratedActionContext, GeneratedActionResult } from './types';
import {
  MICROSOFT_LOGIN_URL,
  buildAdminConsentRequiredResult,
  buildFailureResult,
  buildOauthRequiredResult,
  buildSuccessResult,
  readBoolean,
  readString,
  readStringArray,
  resolveNavigationOverrides,
  resolveTargetFromInput,
  runSimpleNavigation,
  parseWaitMs,
  toNonEmptyString,
} from './runtime';

const OUTLOOK_BASE_URL = 'https://outlook.office.com/mail/';
const ONEDRIVE_BASE_URL = 'https://www.office.com/launch/onedrive';
const WORD_BASE_URL = 'https://www.office.com/launch/word';
const CALENDAR_BASE_URL = 'https://outlook.office.com/calendar/';
const GRAPH_BASE_URL = 'https://graph.microsoft.com/v1.0';

type GraphResponseShape = {
  error?: {
    code?: string;
    message?: string;
    innerError?: {
      code?: string;
      message?: string;
    };
  };
  [key: string]: unknown;
};

class MicrosoftGraphError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly response?: GraphResponseShape
  ) {
    super(message);
    this.name = 'MicrosoftGraphError';
  }

  get isUnauthorized(): boolean {
    return (
      this.status === 401 ||
      /invalidauthenticationtoken|interaction_required|invalid_grant/i.test(this.code || '')
    );
  }

  get requiresAdminConsent(): boolean {
    return (
      this.status === 403 ||
      /aadsts65001|aadsts65004|consent_required|authorization_requestdenied|accessdenied/i.test(
        `${this.code || ''} ${this.message}`
      ) ||
      /admin consent|administrator approval|tenant consent|requires admin approval|not authorized by your organization/i.test(
        this.message
      )
    );
  }
}

class MicrosoftGraphClient {
  constructor(private readonly accessToken: string) {}

  async get(path: string): Promise<any> {
    return this.request(path, { method: 'GET' });
  }

  async post(path: string, body: Record<string, unknown>): Promise<any> {
    return this.request(path, { method: 'POST', body });
  }

  private async request(
    path: string,
    init: { method: 'GET' | 'POST'; body?: Record<string, unknown> }
  ): Promise<any> {
    const response = await fetch(`${GRAPH_BASE_URL}${path}`, {
      method: init.method,
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        'Content-Type': 'application/json',
      },
      ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    });
    const raw = await response.text();
    let payload: GraphResponseShape = {};
    try {
      payload = raw ? (JSON.parse(raw) as GraphResponseShape) : {};
    } catch {
      payload = raw ? ({ raw } as GraphResponseShape) : {};
    }
    if (!response.ok || payload.error) {
      const errorCode =
        toNonEmptyString(payload.error?.code) || toNonEmptyString(payload.error?.innerError?.code);
      const errorMessage =
        toNonEmptyString(payload.error?.message) ||
        toNonEmptyString(payload.error?.innerError?.message) ||
        `Microsoft Graph request failed (${response.status})`;
      throw new MicrosoftGraphError(errorMessage, response.status, errorCode, payload);
    }
    return payload;
  }
}

class MicrosoftAuthExperience {
  private readonly oauthPopupGuidance =
    'Microsoft 365 OAuth is required. Open the Microsoft OAuth popup or consent page, finish sign-in/consent there, then retry the original action. If the popup does not appear automatically, use p1_browser_use to open the Microsoft sign-in page or OAuth callback proof page in the existing tab.';

  private readonly adminConsentGuidance =
    'Admin consent is required. Ask a Microsoft Entra admin to grant tenant-wide consent for the Aglit Microsoft 365 app and requested Microsoft Graph scopes in Entra ID, then retry. If you need proof of the blocked consent screen, use p1_browser_use to open the Microsoft consent page in the existing tab.';

  private readonly apiBaseCandidates = this.resolveLocalApiBaseUrls();

  async resolveOauthStartUrl(): Promise<string> {
    for (const baseUrl of this.apiBaseCandidates) {
      try {
        const response = await fetch(`${baseUrl}/user/oauth/microsoft/start`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...localAppRequestHeaders(baseUrl) },
          body: JSON.stringify({}),
        });
        const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
        const authUrl = toNonEmptyString(payload.authUrl);
        if (response.ok && authUrl) {
          return authUrl;
        }
      } catch {
        // Fall back to the generic login URL below.
      }
    }
    return MICROSOFT_LOGIN_URL;
  }

  buildOauthGuidance(authUrl: string): string {
    return `${this.oauthPopupGuidance} Auth URL: ${authUrl}`;
  }

  buildAdminConsentGuidance(authUrl: string): string {
    return `${this.adminConsentGuidance} Consent entry URL: ${authUrl}`;
  }

  private resolveLocalApiBaseUrls(): string[] {
    const values: string[] = [];
    const add = (value: string | undefined) => {
      const normalized = toNonEmptyString(value)?.replace(/\/+$/, '');
      if (normalized) values.push(normalized);
    };
    add(process.env.AGLIT_API_BASE_URL);
    add(process.env.AGLIT_PUBLIC_API_BASE_URL);
    const configuredPort =
      toNonEmptyString(process.env.SERVER_PORT) || toNonEmptyString(process.env.PORT);
    const ports = configuredPort ? [configuredPort, '49117', '49217'] : ['49117', '49217'];
    for (const port of ports) {
      add(`http://127.0.0.1:${port}`);
      add(`http://localhost:${port}`);
    }
    return Array.from(new Set(values));
  }
}

class Microsoft365WorkspaceTool {
  private readonly runtime = { runTool, sleep, unwrapToolResult };
  private readonly authExperience = new MicrosoftAuthExperience();
  private target: ReturnType<typeof resolveTargetFromInput>;
  private readonly waitMs: number;
  private readonly navOverrides: ReturnType<typeof resolveNavigationOverrides>;
  private readonly reasonPrefix: string;

  constructor(private readonly context: GeneratedActionContext) {
    this.target = resolveTargetFromInput(context.input);
    this.waitMs = parseWaitMs(context.input, 1_000, 10_000);
    this.navOverrides = resolveNavigationOverrides(context.input);
    this.reasonPrefix = `${context.toolId}:${context.action}`;
  }

  async run(): Promise<GeneratedActionResult> {
    if (this.context.action === 'microsoft_login_assist') {
      return this.openMicrosoftLoginAssist();
    }

    const client = this.resolveGraphClient();
    if (!client) {
      const authUrl = await this.authExperience.resolveOauthStartUrl();
      return buildOauthRequiredResult(
        this.context,
        this.target,
        authUrl,
        this.authExperience.buildOauthGuidance(authUrl)
      );
    }

    try {
      switch (this.context.action) {
        case 'open':
          return await this.openWorkspace(client);
        case 'search':
          return await this.searchWorkspace(client);
        case 'open_item':
          return await this.openItem(client);
        case 'create_document':
          return await this.createDocument(client);
        case 'send_email':
          return await this.sendEmail(client);
        case 'schedule_meeting':
          return await this.scheduleMeeting(client);
        default:
          return buildFailureResult(
            this.context,
            this.target,
            `Unsupported action "${this.context.action}".`
          );
      }
    } catch (error) {
      if (error instanceof MicrosoftGraphError) {
        return await this.handleGraphError(error);
      }
      const message = error instanceof Error ? error.message : String(error || 'unknown_error');
      return buildFailureResult(this.context, this.target, message);
    }
  }

  private resolveGraphClient(): MicrosoftGraphClient | null {
    const accessToken =
      readString(this.context.input, ['accessToken', 'graphAccessToken', 'microsoftAccessToken']) ||
      toNonEmptyString(process.env.MICROSOFT_GRAPH_ACCESS_TOKEN) ||
      toNonEmptyString(process.env.M365_GRAPH_ACCESS_TOKEN);
    return accessToken ? new MicrosoftGraphClient(accessToken) : null;
  }

  private async openWorkspace(client: MicrosoftGraphClient): Promise<GeneratedActionResult> {
    const me = await client.get('/me?$select=id,displayName,mail,userPrincipalName');
    const url = readString(this.context.input, ['url']) || OUTLOOK_BASE_URL;
    return await this.navigate(url, {
      source: 'graph',
      me,
    });
  }

  private async searchWorkspace(client: MicrosoftGraphClient): Promise<GeneratedActionResult> {
    const queryText = readString(this.context.input, ['query', 'q', 'searchText']);
    if (!queryText) {
      return buildFailureResult(this.context, this.target, 'query is required for search.');
    }
    const entityTypes = readStringArray(this.context.input, ['entityTypes'], ['entityType']);
    const normalizedEntityTypes =
      entityTypes.length > 0 ? entityTypes : ['message', 'driveItem', 'event'];
    const searchPayload = await client.post('/search/query', {
      requests: [
        {
          entityTypes: normalizedEntityTypes,
          query: {
            queryString: queryText,
          },
          from: 0,
          size: 10,
        },
      ],
    });
    return buildSuccessResult(this.context, this.target, {
      url: OUTLOOK_BASE_URL,
      data: {
        source: 'graph',
        query: queryText,
        entityTypes: normalizedEntityTypes,
        results: searchPayload.value || [],
      },
    });
  }

  private async openItem(client: MicrosoftGraphClient): Promise<GeneratedActionResult> {
    const itemId = readString(this.context.input, ['itemId', 'id']);
    const itemType = readString(this.context.input, ['itemType', 'entityType']);
    if (!itemId || !itemType) {
      return buildFailureResult(
        this.context,
        this.target,
        'itemId and itemType are required for open_item.'
      );
    }
    if (itemType === 'message') {
      const message = await client.get(`/me/messages/${encodeURIComponent(itemId)}`);
      return buildSuccessResult(this.context, this.target, {
        url: `https://outlook.office.com/mail/inbox/id/${encodeURIComponent(itemId)}`,
        data: { source: 'graph', itemType, item: message },
      });
    }
    if (itemType === 'event') {
      const event = await client.get(`/me/events/${encodeURIComponent(itemId)}`);
      return buildSuccessResult(this.context, this.target, {
        url: CALENDAR_BASE_URL,
        data: { source: 'graph', itemType, item: event },
      });
    }
    if (itemType === 'driveItem' || itemType === 'document') {
      const driveItem = await client.get(`/me/drive/items/${encodeURIComponent(itemId)}`);
      return buildSuccessResult(this.context, this.target, {
        url: toNonEmptyString(driveItem.webUrl) || ONEDRIVE_BASE_URL,
        data: { source: 'graph', itemType: 'driveItem', item: driveItem },
      });
    }
    return buildFailureResult(
      this.context,
      this.target,
      `Unsupported itemType "${itemType}" for open_item.`
    );
  }

  private async createDocument(client: MicrosoftGraphClient): Promise<GeneratedActionResult> {
    const name =
      readString(this.context.input, ['name', 'fileName', 'documentName', 'title']) ||
      'Untitled.docx';
    const normalizedName = name.toLowerCase().endsWith('.docx') ? name : `${name}.docx`;
    const created = await client.post('/me/drive/root/children', {
      name: normalizedName,
      file: {},
      '@microsoft.graph.conflictBehavior': 'rename',
    });
    const openInBrowser = readBoolean(this.context.input, 'openInBrowser') ?? false;
    if (openInBrowser) {
      return await this.navigate(toNonEmptyString(created.webUrl) || WORD_BASE_URL, {
        source: 'graph',
        item: created,
      });
    }
    return buildSuccessResult(this.context, this.target, {
      url: toNonEmptyString(created.webUrl) || WORD_BASE_URL,
      data: {
        source: 'graph',
        item: created,
      },
    });
  }

  private async sendEmail(client: MicrosoftGraphClient): Promise<GeneratedActionResult> {
    const recipients = readStringArray(
      this.context.input,
      ['recipients'],
      ['to', 'recipient', 'email']
    );
    const subject = readString(this.context.input, ['subject']) || '';
    const bodyHtml = readString(this.context.input, ['bodyHtml']);
    const bodyText = readString(this.context.input, ['bodyText', 'body']) || '';
    if (recipients.length === 0) {
      return buildFailureResult(
        this.context,
        this.target,
        'At least one recipient is required for send_email.'
      );
    }
    await client.post('/me/sendMail', {
      message: {
        subject,
        body: {
          contentType: bodyHtml ? 'HTML' : 'Text',
          content: bodyHtml || bodyText,
        },
        toRecipients: recipients.map(address => ({
          emailAddress: {
            address,
          },
        })),
      },
      saveToSentItems: true,
    });
    return buildSuccessResult(this.context, this.target, {
      url: OUTLOOK_BASE_URL,
      data: {
        source: 'graph',
        recipientCount: recipients.length,
        subject,
        sent: true,
      },
    });
  }

  private async scheduleMeeting(client: MicrosoftGraphClient): Promise<GeneratedActionResult> {
    const subject = readString(this.context.input, ['subject']) || 'New meeting';
    const start = readString(this.context.input, ['start', 'startDateTime']);
    const end = readString(this.context.input, ['end', 'endDateTime']);
    const attendees = readStringArray(
      this.context.input,
      ['attendees'],
      ['attendee', 'attendeeEmail', 'emails']
    );
    if (!start || !end) {
      return buildFailureResult(
        this.context,
        this.target,
        'start/startDateTime and end/endDateTime are required for schedule_meeting.'
      );
    }
    const event = await client.post('/me/events', {
      subject,
      start: {
        dateTime: start,
        timeZone: readString(this.context.input, ['timeZone']) || 'UTC',
      },
      end: {
        dateTime: end,
        timeZone: readString(this.context.input, ['timeZone']) || 'UTC',
      },
      body: {
        contentType: readString(this.context.input, ['bodyHtml']) ? 'HTML' : 'Text',
        content: readString(this.context.input, ['bodyHtml', 'bodyText', 'body']) || '',
      },
      attendees: attendees.map(address => ({
        emailAddress: {
          address,
        },
        type: 'required',
      })),
      location: {
        displayName: readString(this.context.input, ['location']) || '',
      },
      isOnlineMeeting: (readBoolean(this.context.input, 'isOnlineMeeting') ?? true) === true,
    });
    return buildSuccessResult(this.context, this.target, {
      url: CALENDAR_BASE_URL,
      data: {
        source: 'graph',
        event,
      },
    });
  }

  private async openMicrosoftLoginAssist(): Promise<GeneratedActionResult> {
    const authUrl = await this.authExperience.resolveOauthStartUrl();
    return await this.navigate(authUrl, {
      oauthStartUrl: authUrl,
      guidance: this.authExperience.buildOauthGuidance(authUrl),
    });
  }

  private async navigate(
    url: string,
    data?: Record<string, unknown>
  ): Promise<GeneratedActionResult> {
    const step = await runSimpleNavigation(
      this.context,
      this.runtime,
      this.target,
      url,
      this.reasonPrefix,
      this.navOverrides,
      this.waitMs,
      data
    );
    this.target = step.target;
    return step.result;
  }

  private async handleGraphError(error: MicrosoftGraphError): Promise<GeneratedActionResult> {
    const authUrl = await this.authExperience.resolveOauthStartUrl();
    if (error.requiresAdminConsent) {
      return buildAdminConsentRequiredResult(
        this.context,
        this.target,
        authUrl,
        this.authExperience.buildAdminConsentGuidance(authUrl)
      );
    }
    if (error.isUnauthorized) {
      return buildOauthRequiredResult(
        this.context,
        this.target,
        authUrl,
        this.authExperience.buildOauthGuidance(authUrl)
      );
    }
    return buildFailureResult(this.context, this.target, error.message, {
      data: {
        status: error.status,
        code: error.code,
      },
    });
  }
}

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const tool = new Microsoft365WorkspaceTool(context);
  return await tool.run();
};
