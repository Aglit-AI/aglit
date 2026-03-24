import WebSocket from 'ws';
import { inject, singleton } from 'tsyringe';

import { TaskSchedulerService } from './task-scheduler-service';
import { TaskWebhookService } from './task-webhook-service';

const SOCKET_MODE_OPEN_URL = 'https://slack.com/api/apps.connections.open';
const RECONNECT_DELAY_MS = 5000;
const PING_INTERVAL_MS = 25000;

interface SlackSocketEnvelope {
  envelope_id?: string;
  type?: string;
  payload?: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function toNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

@singleton()
export class TaskSlackSocketModeService {
  private ws: WebSocket | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private started = false;
  private enabled = false;
  private appToken: string | null = null;
  private botToken: string | null = null;

  constructor(
    @inject(TaskSchedulerService) private readonly taskSchedulerService: TaskSchedulerService,
    @inject(TaskWebhookService) private readonly taskWebhookService: TaskWebhookService
  ) {}

  public isEnabled(): boolean {
    return this.enabled || process.env.AGLIT_SLACK_SOCKET_MODE_ENABLED === '1';
  }

  public async start(): Promise<void> {
    if (this.started) {
      return;
    }
    await this.refreshConfiguration();
    if (!this.enabled) {
      return;
    }

    if (!this.appToken) {
      console.warn('[SlackSocketMode] Enabled but AGLIT_SLACK_APP_TOKEN is missing; bridge disabled.');
      return;
    }

    this.started = true;
    await this.connect();
  }

  public async reload(): Promise<void> {
    this.stop();
    await this.start();
  }

  public stop(): void {
    this.started = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // noop
      }
      this.ws = null;
    }
  }

  private async connect(): Promise<void> {
    const socketUrl = await this.openSocketUrl();
    if (!socketUrl) {
      this.scheduleReconnect();
      return;
    }

    const ws = new WebSocket(socketUrl);
    this.ws = ws;

    ws.on('open', () => {
      console.log('[SlackSocketMode] Connected');
      this.startPingLoop();
    });

    ws.on('message', async raw => {
      const message = typeof raw === 'string' ? raw : raw.toString('utf8');
      await this.handleSocketModeMessage(message, ws);
    });

    ws.on('close', () => {
      this.stopPingLoop();
      if (this.ws === ws) {
        this.ws = null;
      }
      if (this.started) {
        console.warn('[SlackSocketMode] Disconnected; reconnecting...');
        this.scheduleReconnect();
      }
    });

    ws.on('error', error => {
      console.warn('[SlackSocketMode] Socket error:', error);
    });
  }

  private scheduleReconnect(): void {
    if (!this.started || this.reconnectTimer) {
      return;
    }

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.started) {
        return;
      }
      void this.connect();
    }, RECONNECT_DELAY_MS);
  }

  private startPingLoop(): void {
    this.stopPingLoop();
    this.pingTimer = setInterval(() => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        return;
      }
      try {
        this.ws.ping();
      } catch {
        // noop
      }
    }, PING_INTERVAL_MS);
  }

  private stopPingLoop(): void {
    if (!this.pingTimer) {
      return;
    }
    clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  private async openSocketUrl(): Promise<string | null> {
    if (!this.appToken) {
      return null;
    }

    let response: Response;
    try {
      response = await fetch(SOCKET_MODE_OPEN_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.appToken}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
      });
    } catch (error) {
      console.warn('[SlackSocketMode] Failed to open socket URL:', error);
      return null;
    }

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      console.warn(`[SlackSocketMode] apps.connections.open failed: ${response.status} ${body}`);
      return null;
    }

    const payload = (await response.json().catch(() => ({}))) as { ok?: boolean; url?: string; error?: string };
    if (!payload?.ok || !payload.url) {
      console.warn(`[SlackSocketMode] apps.connections.open returned error: ${payload?.error ?? 'unknown'}`);
      return null;
    }

    return payload.url;
  }

  public async handleSocketModeMessage(
    message: string,
    socket?: { send: (payload: string) => void }
  ): Promise<void> {
    const envelope = this.parseEnvelope(message);
    if (!envelope) {
      return;
    }

    this.ackEnvelope(envelope, socket ?? this.ws);

    if (envelope.type !== 'events_api') {
      return;
    }

    const payload = isRecord(envelope.payload) ? { ...envelope.payload } : null;
    if (!payload) {
      return;
    }

    const event = isRecord(payload.event) ? payload.event : null;
    if (!event || event.type !== 'message') {
      return;
    }

    const fallbackBotToken = this.botToken ?? toNonEmptyString(process.env.AGLIT_SLACK_BOT_TOKEN);
    if (fallbackBotToken && !payload.bot_token) {
      payload.bot_token = fallbackBotToken;
    }

    await this.taskSchedulerService.triggerWebhookEvent({
      eventType: 'slack.message_received',
      payload,
      headers: {
        'x-slack-socket-mode': '1',
      },
      receivedAt: new Date().toISOString(),
    });
  }

  private parseEnvelope(message: string): SlackSocketEnvelope | null {
    let parsed: unknown;
    try {
      parsed = JSON.parse(message);
    } catch {
      return null;
    }

    if (!isRecord(parsed)) {
      return null;
    }

    return {
      envelope_id: toNonEmptyString(parsed.envelope_id) ?? undefined,
      type: toNonEmptyString(parsed.type) ?? undefined,
      payload: isRecord(parsed.payload) ? parsed.payload : undefined,
    };
  }

  private ackEnvelope(envelope: SlackSocketEnvelope, socket?: { send: (payload: string) => void } | null): void {
    const envelopeId = toNonEmptyString(envelope.envelope_id);
    if (!envelopeId || !socket) {
      return;
    }

    try {
      socket.send(JSON.stringify({ envelope_id: envelopeId }));
    } catch (error) {
      console.warn('[SlackSocketMode] Failed to ACK envelope:', error);
    }
  }

  private async refreshConfiguration(): Promise<void> {
    const envEnabled = process.env.AGLIT_SLACK_SOCKET_MODE_ENABLED === '1';
    const envAppToken = toNonEmptyString(process.env.AGLIT_SLACK_APP_TOKEN);
    const envBotToken = toNonEmptyString(process.env.AGLIT_SLACK_BOT_TOKEN);

    const stored = await this.taskWebhookService.getSlackSocketModeCredentials().catch(() => null);
    const storedEnabled = stored?.enabled === true;
    const storedAppToken = toNonEmptyString(stored?.appToken);
    const storedBotToken = toNonEmptyString(stored?.botToken);

    this.enabled = envEnabled || storedEnabled;
    this.appToken = envAppToken ?? storedAppToken;
    this.botToken = envBotToken ?? storedBotToken;
  }
}
