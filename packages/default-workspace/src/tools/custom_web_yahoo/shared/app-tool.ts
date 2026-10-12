import { resolveToolInput } from './generated/args.js';
import { runTool, sleep, unwrapToolResult } from './generated/runtime.js';

export type AppToolConfig = {
  toolId: string;
  appName: string;
  appId?: string;
};

type AppToolInput = {
  appId?: string;
  windowId?: string;
  open?: boolean;
  waitMs?: number;
};

const resolveAppInput = (raw: Record<string, unknown>): AppToolInput => ({
  appId: typeof raw.appId === 'string' ? raw.appId : undefined,
  windowId: typeof raw.windowId === 'string' ? raw.windowId : undefined,
  open: typeof raw.open === 'boolean' ? raw.open : undefined,
  waitMs: typeof raw.waitMs === 'number' && Number.isFinite(raw.waitMs) ? raw.waitMs : undefined,
});

export async function runAppTool(config: AppToolConfig): Promise<void> {
  const rawInput = resolveToolInput();
  const input = resolveAppInput(rawInput);
  const appId = input.appId || config.appId;
  if (!appId) {
    throw new Error('appId is required to view an application.');
  }

  const shouldOpen = input.open !== false;
  if (shouldOpen) {
    await runTool({
      toolName: 'p1_codex_computer',
      args: { action: 'open', appId },
      reason: `Open ${config.appName}`,
    });
  }

  if (input.waitMs) {
    await sleep(input.waitMs);
  }

  const viewResponse = await runTool({
    toolName: 'p1_codex_computer',
    args: {
      action: 'view',
      appId,
      ...(input.windowId ? { windowId: input.windowId } : {}),
    },
    reason: `View ${config.appName}`,
  });

  const viewResult = unwrapToolResult(viewResponse) || {};
  const firstWindow = Array.isArray(viewResult.windows) ? viewResult.windows[0] : null;
  const vision =
    firstWindow && typeof firstWindow === 'object' ? (firstWindow as any).vision : null;
  const indexPath = vision && typeof vision.indexPath === 'string' ? vision.indexPath : null;
  const indexUri = vision && typeof vision.indexUri === 'string' ? vision.indexUri : null;

  const output = {
    success: true,
    appId,
    appName: viewResult.appName || config.appName,
    windowId: viewResult.windowId || input.windowId || null,
    indexPath,
    indexUri,
    view: viewResult,
  };

  console.log(JSON.stringify(output, null, 2));
}
