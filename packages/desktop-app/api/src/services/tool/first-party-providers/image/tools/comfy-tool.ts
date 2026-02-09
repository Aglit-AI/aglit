import type { CallToolResult } from '@aglit-ai/types';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';
import {
  describeMissingModelHint,
  ensureComfyInstalled,
  getComfyStatus,
  openComfyUi,
  resolveComfyRoot,
  resolveComfyPythonPath,
  startComfyServer,
  stopComfyServer,
} from '../comfy-runtime';
import { asNumber, asOptionalNumber, asString } from './image-tool-utils';

type ComfyAction = 'install' | 'status' | 'start' | 'open_ui' | 'stop';

const normalizeAction = (value: unknown): ComfyAction => {
  const action = (asString(value) || 'status') as ComfyAction;
  const allowed: ComfyAction[] = ['install', 'status', 'start', 'open_ui', 'stop'];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported comfy action: ${action}`);
  }
  return action;
};

export class ComfyTool extends BaseTool {
  get id(): string {
    return 'p1_comfy';
  }

  get name(): string {
    return 'p1_comfy';
  }

  get shortDescription(): string {
    return 'Install/start/stop ComfyUI and open the web UI';
  }

  get categories(): string[] {
    return ['App', 'Image'];
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const action = normalizeAction(args.action);
    try {
      switch (action) {
        case 'install':
          return await this.handleInstall(args);
        case 'status':
          return await this.handleStatus(args);
        case 'start':
          return await this.handleStart(args, false);
        case 'open_ui':
          return await this.handleStart(args, true);
        case 'stop':
          return await this.handleStop(args);
        default:
          return this.createErrorResult(`Unsupported comfy action: ${action}`, {
            windowId: 'system',
          });
      }
    } catch (error) {
      return this.createErrorResult(error instanceof Error ? error.message : String(error), {
        windowId: 'system',
      });
    }
  }

  private async ensureInstalledAndStarted(
    args: Record<string, any>,
    headed = false
  ): Promise<{
    comfyRoot: string;
    pythonPath: string;
    port: number;
    status: Awaited<ReturnType<typeof getComfyStatus>>;
  }> {
    const comfyRoot = resolveComfyRoot(asString(args.comfyRoot));
    const pythonPath = resolveComfyPythonPath(comfyRoot, asString(args.pythonPath));
    const requestedPort = asOptionalNumber(args.port);

    await ensureComfyInstalled({
      comfyRoot,
      pythonPath,
      forceInstallRequirements: args.forceInstallRequirements === true,
    });

    const started = await startComfyServer({
      comfyRoot,
      pythonPath,
      ...(requestedPort ? { port: requestedPort } : {}),
      headed,
      startupTimeoutMs: asNumber(args.startupTimeoutMs, 120000),
    });

    const status = await getComfyStatus({ comfyRoot, pythonPath, port: started.port });
    if (!status.healthy) {
      throw new Error(`ComfyUI is not healthy on port ${status.port}.`);
    }

    return {
      comfyRoot,
      pythonPath,
      port: status.port,
      status,
    };
  }

  private async handleInstall(args: Record<string, any>): Promise<CallToolResult> {
    const comfyRoot = resolveComfyRoot(asString(args.comfyRoot));
    const pythonPath = resolveComfyPythonPath(comfyRoot, asString(args.pythonPath));

    const install = await ensureComfyInstalled({
      comfyRoot,
      pythonPath,
      forceInstallRequirements: args.forceInstallRequirements === true,
    });

    const status = await getComfyStatus({
      comfyRoot,
      pythonPath,
      port: asOptionalNumber(args.port),
    });

    const missingHint = describeMissingModelHint(status);

    return this.createSuccessResult(
      {
        success: true,
        action: 'install',
        install,
        status,
        ...(missingHint ? { message: missingHint } : {}),
      },
      'system',
      missingHint
        ? `ComfyUI installed. ${missingHint}`
        : 'ComfyUI installed and required FLUX models are present.'
    );
  }

  private async handleStatus(args: Record<string, any>): Promise<CallToolResult> {
    const comfyRoot = resolveComfyRoot(asString(args.comfyRoot));
    const pythonPath = resolveComfyPythonPath(comfyRoot, asString(args.pythonPath));
    const port = asOptionalNumber(args.port);
    const status = await getComfyStatus({ comfyRoot, pythonPath, port });
    const missingHint = describeMissingModelHint(status);

    return this.createSuccessResult(
      {
        success: true,
        action: 'status',
        status,
        ...(missingHint ? { message: missingHint } : {}),
      },
      'system',
      missingHint ? `ComfyUI status: ${missingHint}` : 'ComfyUI status retrieved.'
    );
  }

  private async handleStart(args: Record<string, any>, openUi: boolean): Promise<CallToolResult> {
    const { comfyRoot, pythonPath, port, status } = await this.ensureInstalledAndStarted(
      args,
      openUi
    );

    if (openUi) {
      openComfyUi(port);
    }

    return this.createSuccessResult(
      { success: true, action: openUi ? 'open_ui' : 'start', comfyRoot, pythonPath, port, status },
      'system',
      openUi ? `ComfyUI started and UI opened on port ${port}.` : `ComfyUI started on port ${port}.`
    );
  }

  private async handleStop(args: Record<string, any>): Promise<CallToolResult> {
    const port = asOptionalNumber(args.port);
    const pid = asOptionalNumber(args.pid);
    if (!port && !pid) {
      throw new Error('stop requires either port or pid.');
    }
    await stopComfyServer({ ...(port ? { port } : {}), ...(pid ? { pid } : {}) });
    return this.createSuccessResult(
      { success: true, action: 'stop', ...(port ? { port } : {}), ...(pid ? { pid } : {}) },
      'system',
      'ComfyUI stopped.'
    );
  }
}
