import * as fs from 'fs';
import * as path from 'path';

export interface SessionConfigProfiles {
  browserProfileId?: string;
  terminalProfileId?: string;
}

export interface SessionConfigPayload {
  provider?: string;
  model?: string | null;
  agentVersion?: number | string | null;
  createdAt?: string;
  updatedAt?: string;
  prewarmed?: boolean;
  profiles?: SessionConfigProfiles;
  context?: string | null;
  [key: string]: any;
}

const SESSION_CONFIG_FILENAME = 'session-config.json';

export async function updateSessionProfiles(
  sessionPath: string,
  updates: SessionConfigProfiles
): Promise<void> {
  if (!sessionPath) {
    return;
  }

  const { browserProfileId, terminalProfileId } = updates;
  if (!browserProfileId && !terminalProfileId) {
    return;
  }

  try {
    const configPath = path.join(sessionPath, SESSION_CONFIG_FILENAME);
    let config: SessionConfigPayload = {};

    try {
      const raw = await fs.promises.readFile(configPath, 'utf-8');
      config = JSON.parse(raw) as SessionConfigPayload;
    } catch (error) {
      // Create initial config structure if missing or malformed
      config = {};
      const timestamp = new Date().toISOString();
      config.createdAt = timestamp;
      config.provider = config.provider || 'unknown';
    }

    const nextProfiles: SessionConfigProfiles = {
      ...(config.profiles || {}),
    };

    let changed = false;
    if (browserProfileId && nextProfiles.browserProfileId !== browserProfileId) {
      nextProfiles.browserProfileId = browserProfileId;
      changed = true;
    }
    if (terminalProfileId && nextProfiles.terminalProfileId !== terminalProfileId) {
      nextProfiles.terminalProfileId = terminalProfileId;
      changed = true;
    }

    if (!changed) {
      return;
    }

    const now = new Date().toISOString();
    config.profiles = nextProfiles;
    config.updatedAt = now;
    if (!config.createdAt) {
      config.createdAt = now;
    }

    await fs.promises.mkdir(sessionPath, { recursive: true });
    await fs.promises.writeFile(configPath, JSON.stringify(config, null, 2), 'utf-8');
  } catch (error) {
    console.warn('⚠️ [SessionConfig] Failed to update session profiles:', error);
  }
}

export function appendSessionContext(
  basePrompt: string | null | undefined,
  context: string | null | undefined
): string | undefined {
  const trimmedContext = typeof context === 'string' ? context.trim() : '';
  if (!trimmedContext) {
    return basePrompt === undefined ? undefined : basePrompt ?? undefined;
  }

  const contextBlock = `Session Context:\n${trimmedContext}`;

  if (!basePrompt || basePrompt.trim().length === 0) {
    return contextBlock;
  }

  return `${basePrompt}\n\n${contextBlock}`;
}

export function readSessionConfig(sessionPath: string): SessionConfigPayload | null {
  const configPath = path.join(sessionPath, SESSION_CONFIG_FILENAME);
  try {
    if (!fs.existsSync(configPath)) {
      return null;
    }
    const raw = fs.readFileSync(configPath, 'utf-8');
    return JSON.parse(raw) as SessionConfigPayload;
  } catch (error) {
    console.warn('⚠️ [SessionConfig] Failed to read session config:', error);
    return null;
  }
}
