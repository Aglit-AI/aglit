import { singleton } from 'tsyringe';

const SLACK_CHAT_POST_MESSAGE_URL = 'https://slack.com/api/chat.postMessage';
const SLACK_MESSAGE_EVENT_TYPES = new Set([
  'slack.message_received',
  'slack.message.received',
  'slack.message',
]);
const MAX_BLOCKS = 48;
const MAX_BLOCK_TEXT_LENGTH = 2900;
const MAX_FALLBACK_TEXT_LENGTH = 3800;

interface WebhookEvent {
  eventType: string;
  payload: unknown;
  headers: Record<string, string>;
  receivedAt: string;
}

interface StringRecord {
  [key: string]: unknown;
}

export interface SlackInboundMessage {
  eventType: string;
  text: string;
  channelId: string;
  threadTs: string;
  teamId?: string;
  userId?: string;
  botToken?: string;
}

export interface SlackSessionRelayTarget {
  botToken: string;
  channelId: string;
  threadTs?: string;
  teamId?: string;
  userId?: string;
}

export interface SlackPostResult {
  sent: boolean;
  reason?: 'no_target' | 'network_error' | 'http_error' | 'api_error';
  statusCode?: number;
  error?: string;
}

interface SlackBlockText {
  type: 'mrkdwn';
  text: string;
}

interface SlackSectionBlock {
  type: 'section';
  text: SlackBlockText;
}

type SlackBlock = SlackSectionBlock;

function isRecord(value: unknown): value is StringRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function toNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function toOptionalRecord(value: unknown): StringRecord | null {
  return isRecord(value) ? value : null;
}

function normalizeLineEndings(value: string): string {
  return value.replace(/\r\n?/g, '\n');
}

function clampText(value: string, maxLength: number): string {
  if (value.length <= maxLength) {
    return value;
  }
  return `${value.slice(0, Math.max(0, maxLength - 1))}…`;
}

function toSlackInlineMarkdown(value: string): string {
  let text = value;
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<$2|$1>');
  text = text.replace(/\*\*([^*]+)\*\*/g, '*$1*');
  text = text.replace(/__([^_]+)__/g, '*$1*');
  text = text.replace(/~~([^~]+)~~/g, '~$1~');
  return text;
}

function toSlackParagraph(value: string): string {
  const normalized = normalizeLineEndings(value);
  const lines = normalized.split('\n');
  const converted = lines.map(line => {
    const headingMatch = line.match(/^\s*#{1,6}\s+(.+)$/);
    if (headingMatch?.[1]) {
      return `*${toSlackInlineMarkdown(headingMatch[1].trim())}*`;
    }

    const bulletMatch = line.match(/^\s*[-*+]\s+(.+)$/);
    if (bulletMatch?.[1]) {
      return `• ${toSlackInlineMarkdown(bulletMatch[1].trim())}`;
    }

    const numberedMatch = line.match(/^\s*(\d+)\.\s+(.+)$/);
    if (numberedMatch?.[2]) {
      return `${numberedMatch[1]}. ${toSlackInlineMarkdown(numberedMatch[2].trim())}`;
    }

    return toSlackInlineMarkdown(line);
  });

  return converted.join('\n').trim();
}

function splitForSlackSections(value: string): string[] {
  if (!value) {
    return [];
  }

  const chunks: string[] = [];
  let remaining = value;
  while (remaining.length > 0) {
    if (remaining.length <= MAX_BLOCK_TEXT_LENGTH) {
      chunks.push(remaining);
      break;
    }

    const candidate = remaining.slice(0, MAX_BLOCK_TEXT_LENGTH);
    const newlineIndex = candidate.lastIndexOf('\n');
    const splitIndex = newlineIndex > 200 ? newlineIndex : MAX_BLOCK_TEXT_LENGTH;
    chunks.push(remaining.slice(0, splitIndex).trimEnd());
    remaining = remaining.slice(splitIndex).trimStart();
  }

  return chunks.filter(Boolean);
}

function extractMarkdownSegments(markdown: string): Array<{ type: 'text' | 'code'; text: string }> {
  const normalized = normalizeLineEndings(markdown).trim();
  if (!normalized) {
    return [];
  }

  const segments: Array<{ type: 'text' | 'code'; text: string }> = [];
  const fenceRegex = /```([\s\S]*?)```/g;
  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = fenceRegex.exec(normalized)) !== null) {
    const before = normalized.slice(cursor, match.index).trim();
    if (before) {
      segments.push({ type: 'text', text: before });
    }

    const codeText = match[1]?.trim() ?? '';
    if (codeText) {
      segments.push({ type: 'code', text: codeText });
    }

    cursor = match.index + match[0].length;
  }

  const trailing = normalized.slice(cursor).trim();
  if (trailing) {
    segments.push({ type: 'text', text: trailing });
  }

  return segments;
}

export function markdownToSlackBlocks(markdown: string): SlackBlock[] {
  if (typeof markdown !== 'string' || markdown.trim().length === 0) {
    return [];
  }

  const blocks: SlackBlock[] = [];
  const segments = extractMarkdownSegments(markdown);

  for (const segment of segments) {
    if (segment.type === 'code') {
      const codePayload = clampText(`\`\`\`\n${segment.text}\n\`\`\``, MAX_BLOCK_TEXT_LENGTH);
      blocks.push({
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: codePayload,
        },
      });
      continue;
    }

    const paragraphs = segment.text
      .split(/\n{2,}/)
      .map(paragraph => toSlackParagraph(paragraph))
      .filter(paragraph => paragraph.length > 0);

    for (const paragraph of paragraphs) {
      const parts = splitForSlackSections(paragraph);
      for (const part of parts) {
        blocks.push({
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: part,
          },
        });
      }
    }
  }

  if (blocks.length <= MAX_BLOCKS) {
    return blocks;
  }

  return [
    ...blocks.slice(0, MAX_BLOCKS - 1),
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: '…',
      },
    },
  ];
}

export function markdownToSlackFallbackText(markdown: string): string {
  if (typeof markdown !== 'string') {
    return '';
  }

  let text = normalizeLineEndings(markdown);
  text = text.replace(/```([\s\S]*?)```/g, (_, code: string) => `\n${code.trim()}\n`);
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1 ($2)');
  text = text.replace(/\*\*([^*]+)\*\*/g, '$1');
  text = text.replace(/__([^_]+)__/g, '$1');
  text = text.replace(/~~([^~]+)~~/g, '$1');
  text = text.replace(/`([^`]+)`/g, '$1');
  text = text.replace(/^\s*#{1,6}\s+/gm, '');
  text = text.replace(/^\s*[-*+]\s+/gm, '• ');
  text = text.replace(/^\s*(\d+)\.\s+/gm, '$1. ');
  text = text.replace(/\n{3,}/g, '\n\n').trim();

  return clampText(text, MAX_FALLBACK_TEXT_LENGTH);
}

@singleton()
export class TaskSlackRelayService {
  private readonly conversationToSession = new Map<string, string>();
  private readonly sessionTargets = new Map<string, SlackSessionRelayTarget>();

  public supportsEventType(eventType: string): boolean {
    return SLACK_MESSAGE_EVENT_TYPES.has(eventType.trim().toLowerCase());
  }

  public parseInboundMessage(event: WebhookEvent): SlackInboundMessage | null {
    const eventType = toNonEmptyString(event.eventType)?.toLowerCase();
    if (!eventType || !this.supportsEventType(eventType)) {
      return null;
    }

    const payload = toOptionalRecord(event.payload);
    if (!payload) {
      return null;
    }

    const eventPayload = toOptionalRecord(payload.event);
    const rootPayload = eventPayload?.type === 'message' ? eventPayload : payload;

    const subtype = toNonEmptyString(rootPayload.subtype);
    if (subtype && subtype !== 'thread_broadcast') {
      return null;
    }
    if (toNonEmptyString(rootPayload.bot_id)) {
      return null;
    }

    const text =
      toNonEmptyString(rootPayload.text) ??
      toNonEmptyString(toOptionalRecord(rootPayload.message)?.text) ??
      null;
    const channelId =
      toNonEmptyString(rootPayload.channel) ??
      toNonEmptyString(rootPayload.channel_id) ??
      null;

    const threadTs =
      toNonEmptyString(rootPayload.thread_ts) ??
      toNonEmptyString(rootPayload.ts) ??
      toNonEmptyString(rootPayload.message_ts) ??
      toNonEmptyString(toOptionalRecord(rootPayload.message)?.thread_ts) ??
      toNonEmptyString(toOptionalRecord(rootPayload.message)?.ts) ??
      null;

    if (!text || !channelId || !threadTs) {
      return null;
    }

    const replyRecord = toOptionalRecord(payload.reply);
    const botToken =
      toNonEmptyString(replyRecord?.botToken) ??
      toNonEmptyString(replyRecord?.bot_token) ??
      toNonEmptyString(payload.botToken) ??
      toNonEmptyString(payload.bot_token) ??
      toNonEmptyString(payload.slackBotToken) ??
      toNonEmptyString(payload.slack_bot_token) ??
      toNonEmptyString(event.headers['x-slack-bot-token']) ??
      null;

    const teamId =
      toNonEmptyString(payload.team_id) ?? toNonEmptyString(payload.teamId) ?? undefined;
    const userId =
      toNonEmptyString(rootPayload.user) ??
      toNonEmptyString(rootPayload.user_id) ??
      toNonEmptyString(toOptionalRecord(rootPayload.message)?.user) ??
      undefined;

    return {
      eventType,
      text,
      channelId,
      threadTs,
      teamId,
      userId,
      botToken: botToken ?? undefined,
    };
  }

  private toConversationKey(inbound: Pick<SlackInboundMessage, 'channelId' | 'threadTs' | 'teamId'>): string {
    const team = inbound.teamId ?? 'default';
    return `${team}:${inbound.channelId}:${inbound.threadTs}`;
  }

  public resolveSessionForInbound(inbound: SlackInboundMessage): string | null {
    return this.conversationToSession.get(this.toConversationKey(inbound)) ?? null;
  }

  public bindInboundToSession(inbound: SlackInboundMessage, sessionId: string): void {
    const trimmedSession = toNonEmptyString(sessionId);
    if (!trimmedSession) {
      return;
    }

    this.conversationToSession.set(this.toConversationKey(inbound), trimmedSession);

    if (inbound.botToken) {
      this.setSessionRelayTarget(trimmedSession, {
        botToken: inbound.botToken,
        channelId: inbound.channelId,
        threadTs: inbound.threadTs,
        teamId: inbound.teamId,
        userId: inbound.userId,
      });
    }
  }

  public setSessionRelayTarget(sessionId: string, target: SlackSessionRelayTarget): void {
    const trimmedSession = toNonEmptyString(sessionId);
    if (!trimmedSession) {
      return;
    }

    const existing = this.sessionTargets.get(trimmedSession);
    const merged: SlackSessionRelayTarget = {
      botToken: target.botToken,
      channelId: target.channelId,
      threadTs: target.threadTs ?? existing?.threadTs,
      teamId: target.teamId ?? existing?.teamId,
      userId: target.userId ?? existing?.userId,
    };

    if (!merged.botToken || !merged.channelId) {
      return;
    }

    this.sessionTargets.set(trimmedSession, merged);
  }

  public getSessionRelayTarget(sessionId: string): SlackSessionRelayTarget | null {
    const trimmedSession = toNonEmptyString(sessionId);
    if (!trimmedSession) {
      return null;
    }
    return this.sessionTargets.get(trimmedSession) ?? null;
  }

  public buildChatPromptForInbound(inbound: SlackInboundMessage, taskPrompt?: string | null): string {
    const lines: string[] = [
      'This request came from Slack.',
      `Slack channel: ${inbound.channelId}`,
      `Slack thread: ${inbound.threadTs}`,
    ];

    if (inbound.userId) {
      lines.push(`Slack user: ${inbound.userId}`);
    }

    lines.push('', 'Slack message:', inbound.text.trim());

    const base = lines.join('\n');
    const taskPromptText = toNonEmptyString(taskPrompt);
    if (!taskPromptText) {
      return base;
    }

    return `${base}\n\nTask instructions:\n${taskPromptText}`;
  }

  public async postSessionMessage(sessionId: string, markdown: string): Promise<SlackPostResult> {
    const target = this.getSessionRelayTarget(sessionId);
    if (!target) {
      return { sent: false, reason: 'no_target' };
    }

    return this.postMessage(target, markdown);
  }

  public async postMessage(target: SlackSessionRelayTarget, markdown: string): Promise<SlackPostResult> {
    const text = markdownToSlackFallbackText(markdown);
    const blocks = markdownToSlackBlocks(markdown);

    const body: Record<string, unknown> = {
      channel: target.channelId,
      text,
      unfurl_links: false,
      unfurl_media: false,
    };

    if (target.threadTs) {
      body.thread_ts = target.threadTs;
    }

    if (blocks.length > 0) {
      body.blocks = blocks;
    }

    let response: Response;
    try {
      response = await fetch(SLACK_CHAT_POST_MESSAGE_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${target.botToken}`,
          'Content-Type': 'application/json; charset=utf-8',
        },
        body: JSON.stringify(body),
      });
    } catch (error) {
      return {
        sent: false,
        reason: 'network_error',
        error: error instanceof Error ? error.message : String(error),
      };
    }

    if (!response.ok) {
      const textBody = await response.text().catch(() => '');
      return {
        sent: false,
        reason: 'http_error',
        statusCode: response.status,
        error: textBody || `Slack HTTP ${response.status}`,
      };
    }

    const payload = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (payload?.ok !== true) {
      return {
        sent: false,
        reason: 'api_error',
        error: payload?.error || 'slack_api_error',
      };
    }

    return { sent: true };
  }
}
