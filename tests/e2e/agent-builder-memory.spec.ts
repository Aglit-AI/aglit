import { Provider } from '@aglit-ai/types';
import fs from 'fs';
import os from 'os';
import path from 'path';
import fetch from 'node-fetch';
import { test, expect } from '@playwright/test';

import {
  callTool,
  launchDesktopApp,
  waitForAgentList,
  waitForHealth,
} from './utils/desktop-app';

const BUILDER_AGENT_ID = 'shell-script-tool-builder';

const sanitizeSessionId = (raw: string): string => {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) {
    return 'session-default';
  }

  const sanitized = trimmed
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');

  return sanitized || 'session-default';
};

const initSession = async (baseUrl: string, agentId: string) => {
  const response = await fetch(`${baseUrl}/agents/${agentId}/sessions/init`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider: 'claude' as Provider }),
  });

  const payload = await response.json();
  expect(response.ok, JSON.stringify(payload, null, 2)).toBe(true);
  expect(typeof payload.sessionId).toBe('string');
  return payload.sessionId as string;
};

test.describe('Shell script tool builder memory', () => {
  test.setTimeout(240_000);

  test('persists tool metadata and memory across sessions', async () => {
    const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-home-'));
    const previousHome = process.env.HOME;
    const previousUserProfile = process.env.USERPROFILE;

    process.env.HOME = tempHome;
    process.env.USERPROFILE = tempHome;

    let app: Awaited<ReturnType<typeof launchDesktopApp>>['app'] | null = null;
    let userDataRoot: string | null = null;

    try {
      const launchResult = await launchDesktopApp({
        extraEnv: {
          HOME: tempHome,
          USERPROFILE: tempHome,
        },
      });

      app = launchResult.app;
      userDataRoot = launchResult.userDataRoot;

      const baseUrl = `http://localhost:${launchResult.serverPort}`;

      await waitForHealth(baseUrl);
      await waitForAgentList(baseUrl, BUILDER_AGENT_ID);

      const firstSessionId = await initSession(baseUrl, BUILDER_AGENT_ID);
      const sanitizedSessionId = sanitizeSessionId(firstSessionId);

      const toolLabel = `Echo utility ${Date.now()}`;
      const toolDescription = 'Echo back provided text without modification.';
      const createResult = await callTool({
        baseUrl,
        agentId: BUILDER_AGENT_ID,
        sessionId: firstSessionId,
        toolName: 'p1_agent_builder_create_shell_script_tool',
        args: {
          name: toolLabel,
          description: toolDescription,
          categories: ['testing'],
          inputSchema: {
            type: 'object',
            properties: {
              message: {
                type: 'string',
                description: 'Content to echo to stdout',
              },
            },
            required: ['message'],
          },
          outputSchema: {
            type: 'object',
            properties: {
              output: {
                type: 'string',
                description: 'Echoed copy of the provided message',
              },
            },
            required: ['output'],
          },
        },
      });

      const createMeta = (createResult?.result?._meta as any) ?? {};
      const toolInfo = createMeta.result ?? {};
      const createdToolId = toolInfo.toolId as string | undefined;
      expect(typeof createdToolId).toBe('string');

      const toolPath = toolInfo.toolPath as string | undefined;
      expect(typeof toolPath).toBe('string');
      if (toolPath) {
        const normalizedToolPath = toolPath.split(path.sep).join('/');
        expect(normalizedToolPath).toContain(`/.aglit-ai/tools/${sanitizedSessionId}/`);
        expect(fs.existsSync(path.join(toolPath, 'main.sh'))).toBe(true);
      }

      const metadata = toolInfo.metadata ?? {};
      expect(metadata.storagePath).toContain(createdToolId);
      expect(metadata.storagePath.startsWith(`${sanitizedSessionId}/`)).toBe(true);

      const memoryGrouping = `builder-memory-${Date.now()}`;
      const memoryName = `last-tool-created-${Date.now()}`;
      const memoryValue = JSON.stringify(
        {
          sessions: [firstSessionId],
          lastTool: {
            id: createdToolId,
            name: toolLabel,
            storagePath: metadata.storagePath,
          },
        },
        null,
        2,
      );

      const updateResult = await callTool({
        baseUrl,
        agentId: BUILDER_AGENT_ID,
        sessionId: firstSessionId,
        toolName: 'p1_system_update_memory',
        args: {
          name: memoryName,
          type: 'entity',
          grouping: memoryGrouping,
          value: memoryValue,
        },
      });

      const updateMeta = (updateResult?.result?._meta as any) ?? {};
      const updatedMemory = updateMeta.result?.memory ?? {};
      expect(updatedMemory.name).toBe(memoryName);
      expect(updatedMemory.grouping).toBe(memoryGrouping);

      const secondSessionId = await initSession(baseUrl, BUILDER_AGENT_ID);

      const listResult = await callTool({
        baseUrl,
        agentId: BUILDER_AGENT_ID,
        sessionId: secondSessionId,
        toolName: 'p1_system_list_memories',
        args: { grouping: memoryGrouping },
      });

      const memories = ((listResult?.result?._meta as any)?.result?.memories ?? []) as Array<{
        name?: string;
        grouping?: string;
        type?: string;
      }>;
      expect(Array.isArray(memories)).toBe(true);
      const matchingSummary = memories.find(memory => memory.name === memoryName);
      expect(matchingSummary).toBeTruthy();

      const viewResult = await callTool({
        baseUrl,
        agentId: BUILDER_AGENT_ID,
        sessionId: secondSessionId,
        toolName: 'p1_system_view_memory',
        args: {
          name: memoryName,
          grouping: memoryGrouping,
          type: 'entity',
        },
      });

      const viewedMemory = ((viewResult?.result?._meta as any)?.result?.memory ?? {}) as {
        value?: string;
      };
      expect(typeof viewedMemory.value).toBe('string');

      const parsedMemory = (() => {
        try {
          return JSON.parse(viewedMemory.value ?? '');
        } catch (error) {
          return null;
        }
      })();

      expect(parsedMemory).toBeTruthy();
      expect(parsedMemory?.lastTool?.id).toBe(createdToolId);
      expect(parsedMemory?.sessions).toContain(firstSessionId);

      const listToolsResult = await callTool({
        baseUrl,
        agentId: BUILDER_AGENT_ID,
        sessionId: secondSessionId,
        toolName: 'p1_agent_builder_list_shell_script_tools',
        args: {},
      });

      const toolCatalog = ((listToolsResult?.result?._meta as any)?.result?.tools ?? []) as Array<{
        name?: string;
      }>;
      expect(Array.isArray(toolCatalog)).toBe(true);
      console.log('[memory-e2e] toolCatalog entries:', JSON.stringify(toolCatalog, null, 2));
      const createdToolEntry = toolCatalog.find(tool => tool.name === createdToolId);
      expect(createdToolEntry).toBeTruthy();

      let terminalUnavailable = false;
      let terminalSessionId: string | null = null;
      let terminalId: string | null = null;

      try {
        const openTerminalResult = await callTool({
          baseUrl,
          agentId: BUILDER_AGENT_ID,
          sessionId: secondSessionId,
          toolName: 'p1_terminal_open_terminal',
          args: { terminalProfileId: 'terminal-profile-session-home-readonly' },
        });

        terminalSessionId =
          (openTerminalResult?.result?._meta?.sessionId ??
            openTerminalResult?.result?._meta?.session_id) as string | null;
        expect(typeof terminalSessionId).toBe('string');
        terminalId = openTerminalResult?.result?._meta?.terminalId as string | null;
      } catch (error) {
        terminalUnavailable = true;
        console.warn(
          '[memory-e2e] Skipping terminal container validation:',
          error instanceof Error ? error.message : error,
        );
      }

      if (!terminalUnavailable && terminalSessionId) {
        await callTool({
          baseUrl,
          agentId: BUILDER_AGENT_ID,
          sessionId: secondSessionId,
          toolName: 'p1_terminal_terminal_type',
          args: {
            terminal_id: terminalId ?? undefined,
            text_to_be_typed: 'ls ~/.aglit-ai/sessions\n',
          },
          context: { sessionId: terminalSessionId },
        });

        const viewResult = await callTool({
          baseUrl,
          agentId: BUILDER_AGENT_ID,
          sessionId: secondSessionId,
          toolName: 'p1_terminal_view_terminal',
          args: { terminal_id: terminalId ?? undefined },
          context: { sessionId: terminalSessionId },
        });

        const sessionListing = viewResult?.result?.content?.[0]?.text ?? '';
        expect(typeof sessionListing).toBe('string');
        expect(sessionListing).toContain(firstSessionId);
      }
    } finally {
      if (app) {
        await app.close();
      }

      if (userDataRoot && fs.existsSync(userDataRoot)) {
        try {
          fs.rmSync(userDataRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        } catch (error) {
          console.warn(
            `[e2e-cleanup] Failed to remove userDataRoot ${userDataRoot}:`,
            error instanceof Error ? error.message : error
          );
        }
      }

      if (previousHome === undefined) {
        delete process.env.HOME;
      } else {
        process.env.HOME = previousHome;
      }

      if (previousUserProfile === undefined) {
        delete process.env.USERPROFILE;
      } else {
        process.env.USERPROFILE = previousUserProfile;
      }

      if (fs.existsSync(tempHome)) {
        try {
          fs.rmSync(tempHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        } catch (error) {
          console.warn(
            `[e2e-cleanup] Failed to remove tempHome ${tempHome}:`,
            error instanceof Error ? error.message : error
          );
        }
      }
    }
  });
});
