import { CallToolResult, getToolSchema } from '@aglit-ai/types';
import { container } from 'tsyringe';
import { BaseTool } from '../../base-tool';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { PlotTool } from './plot-tool';
import { SlidesTool } from './slides-tool';
import { SpreadsheetsTool } from './spreadsheets-tool';
import { TranscribeSpeechTool } from './transcribe-speech-tool';
import { ACTION_OS_EXTENSION } from '../../../../../utils/tool-schema-os-filter';

type OfficeTarget = 'slides' | 'spreadsheets' | 'plot' | 'app' | 'transcribe';
type AppTarget =
  | 'calendar'
  | 'reminders'
  | 'notes'
  | 'mail'
  | 'contacts'
  | 'photos'
  | 'call'
  | 'find_my_friends';

const normalizeOs = (value: string): string => value.toLowerCase();
const normalizeAction = (value: string): string => value.trim();
const extractAppActionOsMap = (): Record<string, string[]> | null => {
  const schema = getToolSchema('p1_office')?.inputSchema as any;
  const variants = Array.isArray(schema?.oneOf) ? schema.oneOf : [];
  for (const variant of variants) {
    if (variant?.properties?.tool?.const === 'app') {
      const actionSchema = variant?.properties?.action;
      const actionMap = actionSchema?.[ACTION_OS_EXTENSION];
      if (actionMap && typeof actionMap === 'object') {
        return actionMap as Record<string, string[]>;
      }
    }
  }
  return null;
};
const APP_ACTION_OS_MAP = extractAppActionOsMap();

const isActionSupportedForOs = (action: string, os: string): boolean => {
  if (!APP_ACTION_OS_MAP) {
    return true;
  }
  const normalizedAction = normalizeAction(action);
  const allowed = APP_ACTION_OS_MAP[normalizedAction];
  if (!Array.isArray(allowed)) {
    return true;
  }
  const normalizedOs = normalizeOs(os);
  return allowed.map(normalizeOs).includes(normalizedOs);
};

/**
 * Consolidated office tool for slides, spreadsheets, and plots.
 */
export class OfficeTool extends BaseTool {
  private readonly tools: Map<OfficeTarget, BaseTool>;

  constructor() {
    super();
    this.tools = new Map<OfficeTarget, BaseTool>([
      ['slides', new SlidesTool()],
      ['spreadsheets', new SpreadsheetsTool()],
      ['plot', new PlotTool()],
      ['transcribe', new TranscribeSpeechTool()],
    ]);
  }

  get id(): string {
    return 'p1_office';
  }

  get name(): string {
    return 'p1_office';
  }

  get displayName(): string {
    return getToolSchema('p1_office')?.displayName ?? 'Office';
  }

  get description(): string {
    return getToolSchema('p1_office')?.description ?? 'Create slides, spreadsheets, and charts.';
  }

  get categories(): string[] {
    return ['System'];
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { tool, action, args: nestedArgs, ...rest } = args ?? {};
    if (!tool) {
      return this.createErrorResult('tool is required');
    }
    if (!action) {
      return this.createErrorResult('action is required');
    }

    const target = String(tool) as OfficeTarget;
    if (target === 'app') {
      return this.executeAppAction(action, nestedArgs ?? {}, rest, context);
    }
    const delegate = this.tools.get(target);
    if (!delegate) {
      return this.createErrorResult(`Unsupported office tool: ${tool}`);
    }

    const forwardedArgs = { action, ...(nestedArgs ?? {}), ...rest };
    return delegate.execute(forwardedArgs, context);
  }

  private async executeAppAction(
    action: string,
    nestedArgs: Record<string, any>,
    rest: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const app = rest.app ?? nestedArgs.app;
    if (!app) {
      return this.createErrorResult('app is required for tool=app');
    }
    const normalizedAction = String(action);
    if (!isActionSupportedForOs(normalizedAction, process.platform)) {
      return this.createErrorResult(
        `Action "${normalizedAction}" is not supported on ${process.platform}.`
      );
    }

    const appTarget = String(app) as AppTarget;
    const toolIdMap: Record<AppTarget, string> = {
      calendar: 'office_app_calendar',
      reminders: 'office_app_reminders',
      notes: 'office_app_notes',
      mail: 'office_app_mail',
      contacts: 'office_app_contacts',
      photos: 'office_app_photos',
      call: 'office_app_call',
      find_my_friends: 'office_app_find_my_friends',
    };

    const toolId = toolIdMap[appTarget];
    if (!toolId) {
      return this.createErrorResult(`Unsupported app: ${app}`);
    }

    if (process.platform === 'darwin') {
      const { AppleProvider } = await import('../../app/apple/apple-provider');
      const provider = container.resolve(AppleProvider);
      const forwardedArgs = { action, ...nestedArgs, ...rest };
      return provider.callTool(toolId, forwardedArgs, context);
    }

    if (process.platform === 'win32') {
      const { WindowsProvider } = await import('../../app/windows/windows-provider');
      const provider = container.resolve(WindowsProvider);
      if (!provider.hasTool(toolId)) {
        return this.createErrorResult(`App tools (${app}) are not available on Windows.`);
      }
      const forwardedArgs = { action, ...nestedArgs, ...rest };
      return provider.callTool(toolId, forwardedArgs, context);
    }

    return this.createErrorResult(`App tools (${app}) are only available on macOS or Windows.`);
  }
}
