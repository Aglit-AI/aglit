import { CallToolResult } from '@aglit-ai/types';
import { BaseTool } from '../../base-tool';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { spawn } from 'child_process';
import { PathManager } from '../../../../../utils/path-manager';
import { BaseRouter } from '../../../../../utils/base-router';
import { withWindowsHideSpawn } from '../../../../../utils/subprocess';

type PlotTheme = 'business_light' | 'business_dark';

type PlotState = {
  library: 'plotly';
  theme: PlotTheme;
  title?: string;
  data: Array<Record<string, unknown>>;
  layout: Record<string, unknown>;
  config: Record<string, unknown>;
  width?: number;
  height?: number;
  outputPath?: string;
};

const DEFAULT_THEME: PlotTheme = 'business_light';
const DEFAULT_WIDTH = 1200;
const DEFAULT_HEIGHT = 720;

const THEMES: Record<
  PlotTheme,
  {
    pageBackground: string;
    cardBackground: string;
    plotBackground: string;
    text: string;
    subtleText: string;
    grid: string;
    axis: string;
    accent: string;
    colorway: string[];
  }
> = {
  business_light: {
    pageBackground: 'linear-gradient(135deg, #f4f6fb 0%, #eef2f7 50%, #f9fafb 100%)',
    cardBackground: '#ffffff',
    plotBackground: '#ffffff',
    text: '#1f2937',
    subtleText: '#64748b',
    grid: '#e2e8f0',
    axis: '#cbd5f5',
    accent: '#2563eb',
    colorway: ['#2563eb', '#16a34a', '#f59e0b', '#dc2626', '#0ea5e9', '#9333ea'],
  },
  business_dark: {
    pageBackground: 'linear-gradient(135deg, #0b1220 0%, #111827 55%, #0f172a 100%)',
    cardBackground: '#0f172a',
    plotBackground: '#0f172a',
    text: '#e2e8f0',
    subtleText: '#94a3b8',
    grid: '#1e293b',
    axis: '#334155',
    accent: '#38bdf8',
    colorway: ['#38bdf8', '#22c55e', '#f97316', '#ef4444', '#a78bfa', '#f59e0b'],
  },
};

export class PlotTool extends BaseTool {
  private static plots = new Map<string, PlotState>();

  get id(): string {
    return 'p1_plot';
  }

  get name(): string {
    return 'p1_plot';
  }

  get displayName(): string {
    return 'Create Plots';
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const action = args.action as string;
      switch (action) {
        case 'create':
          return this.handleCreate(args, context);
        case 'update':
          return this.handleUpdate(args);
        case 'render':
          return this.handleRender(args, context);
        case 'open':
          return this.handleOpen(args, context);
        case 'close':
          return this.handleClose(args);
        default:
          return this.createErrorResult(`Unknown action: ${action}`);
      }
    } catch (error) {
      return this.createErrorResult(error as Error);
    }
  }

  private async handleCreate(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const plotId = randomUUID();
    const theme = this.parseTheme(args.theme);
    const rawData = this.parseData(args.data);
    const data = this.normalizeData(rawData, args);
    const width = this.parseDimension(args.width, DEFAULT_WIDTH);
    const height = this.parseDimension(args.height, DEFAULT_HEIGHT);
    const layout = this.mergeLayout(
      this.buildDefaultLayout(args.title, width, height, theme),
      this.parseLayout(args.layout)
    );
    const config = this.mergeConfig(this.defaultConfig(), this.parseConfig(args.config));

    PlotTool.plots.set(plotId, {
      library: 'plotly',
      theme,
      title: args.title as string | undefined,
      data,
      layout,
      config,
      width,
      height,
    });

    // Auto-render and open when data is provided
    if (data.length > 0) {
      const renderResult = await this.handleRender({ plot_id: plotId }, context);
      if (renderResult.isError) {
        return renderResult;
      }
      const plot = this.getPlot(plotId);

      await this.handleOpen({ plot_id: plotId }, context);

      return this.createSuccessResult({
        success: true,
        plot_id: plotId,
        path: plot.outputPath,
        message: 'Plot created, rendered, and opened.',
      });
    }

    return this.createSuccessResult({
      success: true,
      plot_id: plotId,
      message: 'Plot initialized (no data provided yet — call update then render to display).',
    });
  }

  private handleUpdate(args: Record<string, any>): CallToolResult {
    const plotId = this.requireString(args.plot_id, 'plot_id');
    const plot = this.getPlot(plotId);

    if (args.theme) {
      plot.theme = this.parseTheme(args.theme);
    }
    if (args.title) {
      plot.title = args.title as string;
    }
    if (args.data) {
      plot.data = this.parseData(args.data);
    }
    if (args.layout) {
      plot.layout = this.mergeLayout(plot.layout, this.parseLayout(args.layout));
    }
    if (args.config) {
      plot.config = this.mergeConfig(plot.config, this.parseConfig(args.config));
    }
    if (args.width || args.height) {
      plot.width = this.parseDimension(args.width, plot.width ?? DEFAULT_WIDTH);
      plot.height = this.parseDimension(args.height, plot.height ?? DEFAULT_HEIGHT);
    }

    plot.layout = this.mergeLayout(
      this.buildDefaultLayout(plot.title, plot.width, plot.height, plot.theme),
      plot.layout
    );

    return this.createSuccessResult({
      success: true,
      plot_id: plotId,
      message: 'Plot updated.',
    });
  }

  private async handleRender(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const plotId = this.requireString(args.plot_id, 'plot_id');
    const plot = this.getPlot(plotId);

    if (!plot.data || plot.data.length === 0) {
      return this.createErrorResult('Plot data is empty. Provide data before rendering.');
    }

    const outputPath = this.resolveOutputPath(plotId, args.output_path, context);
    const html = this.buildHtml(plot, outputPath);
    fs.writeFileSync(outputPath, html, 'utf-8');
    plot.outputPath = outputPath;

    return this.createSuccessResult({
      success: true,
      plot_id: plotId,
      path: outputPath,
      message: 'Plot rendered to HTML.',
    });
  }

  private async handleOpen(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const filePath = this.resolveOpenPath(args);
    const fileUrl = `file://${filePath}`;
    const agentId = context?.agentId?.trim() || 'root-agent';
    const sessionId = context?.sessionId?.trim();

    if (sessionId) {
      try {
        const response = await BaseRouter.handleApiRequest(
          {
            method: 'POST',
            path: `/agents/${encodeURIComponent(agentId)}/tools/execute`,
            body: {
              jsonrpc: '2.0',
              id: 1,
              params: {
                name: 'p1_browser',
                arguments: {
                  action: 'navigate',
                  url: fileUrl,
                  agentId,
                  x_aglit_ai_tool_reason: 'PlotTool: Open rendered plot in browser',
                },
              },
              context: { sessionId, agentId },
              _meta: { sessionId, conversationSessionId: sessionId },
            },
          },
          { isIpc: true, allowError: true }
        );

        const navigateResult = response?.content?.[0]?.text
          ? JSON.parse(response.content[0].text)
          : response;

        if (navigateResult?.success !== false) {
          return this.createSuccessResult({
            success: true,
            path: filePath,
            windowId: navigateResult?.windowId ?? navigateResult?.sessionId,
            message: 'Opened plot in browser.',
          });
        }
      } catch {
        // Fall through to spawn fallback
      }
    }

    // Fallback: open with system default
    const result = await runCommand('open', [filePath], 10000);
    if (!result.success) {
      return this.createErrorResult(`Failed to open plot: ${result.stderr}`);
    }
    return this.createSuccessResult({
      success: true,
      path: filePath,
      message: 'Opened plot.',
    });
  }

  private handleClose(args: Record<string, any>): CallToolResult {
    const plotId = this.requireString(args.plot_id, 'plot_id');
    const deleted = PlotTool.plots.delete(plotId);
    return this.createSuccessResult({
      success: deleted,
      plot_id: plotId,
      message: deleted ? 'Plot released.' : 'Plot not found.',
    });
  }

  private buildHtml(plot: PlotState, outputPath: string): string {
    const theme = THEMES[plot.theme];
    const dataJson = JSON.stringify(plot.data);
    const layoutJson = JSON.stringify(plot.layout);
    const configJson = JSON.stringify(plot.config);
    const title = plot.title || 'Interactive Chart';
    const fileUrl = `file://${outputPath}`;

    return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(title)}</title>
    <script src="https://cdn.plot.ly/plotly-2.27.0.min.js"></script>
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
    <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@300;400;500;600&family=Space+Grotesk:wght@400;500;600&display=swap" rel="stylesheet" />
    <style>
      :root {
        --page-bg: ${theme.pageBackground};
        --card-bg: ${theme.cardBackground};
        --plot-bg: ${theme.plotBackground};
        --text: ${theme.text};
        --subtle-text: ${theme.subtleText};
        --accent: ${theme.accent};
      }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        min-height: 100vh;
        background: var(--page-bg);
        color: var(--text);
        font-family: "IBM Plex Sans", "Space Grotesk", "Avenir Next", "Segoe UI", sans-serif;
        display: flex;
        align-items: stretch;
        justify-content: center;
        padding: 32px;
      }
      .plot-shell {
        width: 100%;
        max-width: 1400px;
        background: var(--card-bg);
        border-radius: 24px;
        box-shadow: 0 20px 50px rgba(15, 23, 42, 0.12);
        padding: 28px;
        display: flex;
        flex-direction: column;
        gap: 16px;
      }
      .plot-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 16px;
      }
      .plot-title {
        font-family: "Space Grotesk", "IBM Plex Sans", sans-serif;
        font-size: 20px;
        font-weight: 600;
        letter-spacing: -0.01em;
      }
      .plot-meta {
        font-size: 12px;
        color: var(--subtle-text);
      }
      #chart {
        width: 100%;
        height: ${plot.height ?? DEFAULT_HEIGHT}px;
      }
      @media (max-width: 720px) {
        body { padding: 18px; }
        .plot-shell { padding: 20px; border-radius: 18px; }
        #chart { height: 520px; }
      }
    </style>
  </head>
  <body>
    <div class="plot-shell">
      <div class="plot-header">
        <div class="plot-title">${escapeHtml(title)}</div>
        <div class="plot-meta">${escapeHtml(fileUrl)}</div>
      </div>
      <div id="chart"></div>
    </div>
    <script>
      const data = ${dataJson};
      const layout = ${layoutJson};
      const config = ${configJson};
      Plotly.newPlot("chart", data, layout, config);
    </script>
  </body>
</html>`;
  }

  private buildDefaultLayout(
    title: string | undefined,
    width: number | undefined,
    height: number | undefined,
    theme: PlotTheme
  ): Record<string, unknown> {
    const palette = THEMES[theme];
    const layout: Record<string, unknown> = {
      title: {
        text: title ?? 'Interactive Chart',
        x: 0.02,
        font: {
          size: 20,
          family: '"Space Grotesk", "IBM Plex Sans", "Avenir Next", "Segoe UI", sans-serif',
          color: palette.text,
        },
      },
      font: {
        family: '"IBM Plex Sans", "Space Grotesk", "Avenir Next", "Segoe UI", sans-serif',
        color: palette.text,
        size: 13,
      },
      paper_bgcolor: 'rgba(0,0,0,0)',
      plot_bgcolor: palette.plotBackground,
      margin: { t: 70, l: 60, r: 40, b: 60 },
      xaxis: {
        showgrid: false,
        zeroline: false,
        linecolor: palette.axis,
        tickfont: { color: palette.subtleText },
      },
      yaxis: {
        showgrid: true,
        gridcolor: palette.grid,
        zeroline: false,
        linecolor: palette.axis,
        tickfont: { color: palette.subtleText },
      },
      colorway: palette.colorway,
    };

    if (width) {
      layout.width = width;
    }
    if (height) {
      layout.height = height;
    }

    return layout;
  }

  private defaultConfig(): Record<string, unknown> {
    return {
      responsive: true,
      displaylogo: false,
      modeBarButtonsToRemove: ['select2d', 'lasso2d'],
    };
  }

  private mergeLayout(
    base: Record<string, unknown>,
    override: Record<string, unknown>
  ): Record<string, unknown> {
    return {
      ...base,
      ...override,
      title: {
        ...(base.title as Record<string, unknown>),
        ...(override.title as Record<string, unknown> | undefined),
      },
      font: {
        ...(base.font as Record<string, unknown>),
        ...(override.font as Record<string, unknown> | undefined),
      },
      margin: {
        ...(base.margin as Record<string, unknown>),
        ...(override.margin as Record<string, unknown> | undefined),
      },
      xaxis: {
        ...(base.xaxis as Record<string, unknown>),
        ...(override.xaxis as Record<string, unknown> | undefined),
      },
      yaxis: {
        ...(base.yaxis as Record<string, unknown>),
        ...(override.yaxis as Record<string, unknown> | undefined),
      },
      legend: {
        ...(base.legend as Record<string, unknown>),
        ...(override.legend as Record<string, unknown> | undefined),
      },
    };
  }

  private mergeConfig(
    base: Record<string, unknown>,
    override: Record<string, unknown>
  ): Record<string, unknown> {
    return { ...base, ...override };
  }

  private parseTheme(value: unknown): PlotTheme {
    return value === 'business_dark' ? 'business_dark' : DEFAULT_THEME;
  }

  private parseData(value: unknown): Array<Record<string, unknown>> {
    if (!value) {
      return [];
    }
    if (!Array.isArray(value)) {
      throw new Error('data must be an array of Plotly traces.');
    }
    return value as Array<Record<string, unknown>>;
  }

  /**
   * Convert flat-record data to Plotly traces when the LLM passes simplified format.
   * E.g. [{Category: "Forecast", Value: 2928000000}, ...] with type="bar"
   * becomes [{type: "bar", x: ["Forecast", ...], y: [2928000000, ...]}]
   */
  private normalizeData(
    data: Array<Record<string, unknown>>,
    args: Record<string, any>
  ): Array<Record<string, unknown>> {
    if (data.length === 0) return data;

    // If data already looks like Plotly traces (has x/y or type), pass through
    const first = data[0];
    const PLOTLY_KEYS = ['x', 'y', 'z', 'values', 'labels', 'lat', 'lon'];
    if (PLOTLY_KEYS.some(k => k in first)) {
      return data;
    }

    // Data is flat records — convert to a single Plotly trace
    const chartType = (args.type as string) || 'bar';
    const keys = Object.keys(first);
    if (keys.length < 2) return data;

    // Determine x (category) and y (value) columns
    let xKey = args.xAxis as string | undefined;
    let yKey = args.yAxis as string | undefined;

    if (!xKey || !yKey) {
      // Auto-detect: first string-valued column is x, first numeric column is y
      for (const k of keys) {
        if (!xKey && typeof first[k] === 'string') xKey = k;
        if (!yKey && typeof first[k] === 'number') yKey = k;
      }
    }

    if (!xKey || !yKey) return data;

    const xValues = data.map(row => row[xKey!]);
    const yValues = data.map(row => row[yKey!]);

    return [{ type: chartType, x: xValues, y: yValues }];
  }

  private parseLayout(value: unknown): Record<string, unknown> {
    if (!value) {
      return {};
    }
    if (typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('layout must be an object.');
    }
    return value as Record<string, unknown>;
  }

  private parseConfig(value: unknown): Record<string, unknown> {
    if (!value) {
      return {};
    }
    if (typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('config must be an object.');
    }
    return value as Record<string, unknown>;
  }

  private parseDimension(value: unknown, fallback: number): number {
    if (typeof value !== 'number' || Number.isNaN(value)) {
      return fallback;
    }
    return Math.min(Math.max(value, 320), 2400);
  }

  private resolveOutputPath(
    plotId: string,
    outputPath: unknown,
    context?: ToolExecutionContext
  ): string {
    if (typeof outputPath === 'string' && outputPath.trim()) {
      return outputPath;
    }
    const baseDir = this.resolveDefaultDirectory(context);
    if (!fs.existsSync(baseDir)) {
      fs.mkdirSync(baseDir, { recursive: true });
    }
    return path.join(baseDir, `plot-${plotId}.html`);
  }

  private resolveOpenPath(args: Record<string, any>): string {
    if (typeof args.file_path === 'string' && args.file_path.trim()) {
      return args.file_path;
    }
    const plotId = this.requireString(args.plot_id, 'plot_id');
    const plot = this.getPlot(plotId);
    if (!plot.outputPath) {
      throw new Error('Plot has not been rendered yet.');
    }
    return plot.outputPath;
  }

  private resolveDefaultDirectory(context?: ToolExecutionContext): string {
    const agentId = context?.agentId?.trim() || 'root-agent';
    const sessionId = context?.sessionId?.trim();
    if (!sessionId) {
      return path.join(PathManager.getUserDataPath(), 'plots');
    }
    return path.join(
      PathManager.getUserDataPath(),
      'agents',
      agentId,
      'sessions',
      sessionId,
      'artifacts',
      'plots'
    );
  }

  private requireString(value: unknown, fieldName: string): string {
    if (!value || typeof value !== 'string') {
      throw new Error(`${fieldName} is required and must be a string.`);
    }
    return value;
  }

  private getPlot(plotId: string): PlotState {
    const plot = PlotTool.plots.get(plotId);
    if (!plot) {
      throw new Error(`Plot not found: ${plotId}`);
    }
    return plot;
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

type RunCommandResult = {
  success: boolean;
  stdout: string;
  stderr: string;
};

function runCommand(command: string, args: string[], timeoutMs = 30000): Promise<RunCommandResult> {
  return new Promise(resolve => {
    const child = spawn(command, args, withWindowsHideSpawn({ stdio: 'pipe' }));
    let stdout = '';
    let stderr = '';
    const stdoutStream = child.stdout;
    const stderrStream = child.stderr;
    if (!stdoutStream || !stderrStream) {
      resolve({ success: false, stdout, stderr: 'Process streams unavailable' });
      return;
    }

    const timeout = setTimeout(() => {
      child.kill('SIGKILL');
      resolve({ success: false, stdout, stderr: 'Command timed out' });
    }, timeoutMs);

    stdoutStream.on('data', data => {
      stdout += data.toString();
    });
    stderrStream.on('data', data => {
      stderr += data.toString();
    });
    child.on('error', error => {
      clearTimeout(timeout);
      resolve({ success: false, stdout, stderr: error.message });
    });
    child.on('close', code => {
      clearTimeout(timeout);
      resolve({ success: code === 0, stdout, stderr });
    });
  });
}
