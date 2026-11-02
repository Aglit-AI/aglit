/* eslint-disable max-lines */
// =============================================================================
// AUTO-GENERATED FILE - Do not edit manually
// =============================================================================
// Generated from: packages/types/schema/tool-schemas/*.yaml
// Regenerate with: node scripts/sync/sync-tool-interface.js
// =============================================================================

import type {
  P1AgentInput,
  P1AgentOutput,
  P1WorkspacesInput,
  P1WorkspacesOutput,
  P1AndroidInput,
  P1AndroidOutput,
  P1ApprovalsInput,
  P1ApprovalsOutput,
  P1BrowserInput,
  P1BrowserOutput,
  P1CameraInput,
  P1CameraOutput,
  P1ChatInput,
  P1ChatOutput,
  P1CodeInput,
  P1CodeOutput,
  P1CodexBrowserInput,
  P1CodexBrowserOutput,
  P1CodexComputerInput,
  P1CodexComputerOutput,
  P1CustomInput,
  P1CustomOutput,
  P1DesktopInput,
  P1DesktopOutput,
  P1DeviceInput,
  P1DeviceOutput,
  P1DrawInput,
  P1DrawOutput,
  P1EmployeeInput,
  P1EmployeeOutput,
  P1FileInput,
  P1FileOutput,
  P1IphoneInput,
  P1IphoneOutput,
  P1LivestreamInput,
  P1LivestreamOutput,
  P1McpInput,
  P1McpOutput,
  P1MemoryInput,
  P1MemoryOutput,
  P1ModelInput,
  P1ModelOutput,
  P1MusicInput,
  P1MusicOutput,
  P1PasswordsInput,
  P1PasswordsOutput,
  P1PdfInput,
  P1PdfOutput,
  P1PhotosInput,
  P1PhotosOutput,
  P1ProfileInput,
  P1ProfileOutput,
  P1RemoteInput,
  P1RemoteOutput,
  P1SystemInput,
  P1SystemOutput,
  P1TaskInput,
  P1TaskOutput,
  P1TerminalInput,
  P1TerminalOutput,
  P1TodoInput,
  P1TodoOutput,
  P1ToolInput,
  P1ToolOutput,
} from '@aglit-ai/types';

import { executeTool, type ToolExecutionResult, type ToolExecutionMetaOptions } from '../hooks/useToolsAPI';

// =============================================================================
// All Tools (by tool ID)
// =============================================================================

/**
 * Auto-generated tool client with strongly-typed tool invocations.
 *
 * @example
 * ```typescript
 * const result = await tools.p1_system_list_browser_profiles();
 * if (result.success && result.data) {
 *   console.log(result.data.profiles);
 * }
 * ```
 */
export const tools = {
  /**
   * Agent
   * @param args - Tool arguments
   * @param x_aglit_ai_tool_reason - Required reason for this tool execution
   * @param options - Additional execution options (agentId, sessionId, etc.)
   */
  p1_agent: (args: P1AgentInput, x_aglit_ai_tool_reason: string, options?: ToolExecutionMetaOptions): Promise<ToolExecutionResult<P1AgentOutput>> =>
    executeTool({
      toolName: 'p1_agent',
      args,
      x_aglit_ai_tool_reason,
      ...options,
    }),
  /**
   * Workspaces'
   * @param args - Tool arguments
   * @param x_aglit_ai_tool_reason - Required reason for this tool execution
   * @param options - Additional execution options (agentId, sessionId, etc.)
   */
  p1_workspaces: (args: P1WorkspacesInput, x_aglit_ai_tool_reason: string, options?: ToolExecutionMetaOptions): Promise<ToolExecutionResult<P1WorkspacesOutput>> =>
    executeTool({
      toolName: 'p1_workspaces',
      args,
      x_aglit_ai_tool_reason,
      ...options,
    }),
  /**
   * Android
   * @param args - Tool arguments
   * @param x_aglit_ai_tool_reason - Required reason for this tool execution
   * @param options - Additional execution options (agentId, sessionId, etc.)
   */
  p1_android: (args: P1AndroidInput, x_aglit_ai_tool_reason: string, options?: ToolExecutionMetaOptions): Promise<ToolExecutionResult<P1AndroidOutput>> =>
    executeTool({
      toolName: 'p1_android',
      args,
      x_aglit_ai_tool_reason,
      ...options,
    }),
  /**
   * Tool Approvals
   * @param args - Tool arguments
   * @param x_aglit_ai_tool_reason - Required reason for this tool execution
   * @param options - Additional execution options (agentId, sessionId, etc.)
   */
  p1_approvals: (args: P1ApprovalsInput, x_aglit_ai_tool_reason: string, options?: ToolExecutionMetaOptions): Promise<ToolExecutionResult<P1ApprovalsOutput>> =>
    executeTool({
      toolName: 'p1_approvals',
      args,
      x_aglit_ai_tool_reason,
      ...options,
    }),
  /**
   * Browser
   * @param args - Tool arguments
   * @param x_aglit_ai_tool_reason - Required reason for this tool execution
   * @param options - Additional execution options (agentId, sessionId, etc.)
   */
  p1_browser: (args: P1BrowserInput, x_aglit_ai_tool_reason: string, options?: ToolExecutionMetaOptions): Promise<ToolExecutionResult<P1BrowserOutput>> =>
    executeTool({
      toolName: 'p1_browser',
      args,
      x_aglit_ai_tool_reason,
      ...options,
    }),
  /**
   * Camera
   * @param args - Tool arguments
   * @param x_aglit_ai_tool_reason - Required reason for this tool execution
   * @param options - Additional execution options (agentId, sessionId, etc.)
   */
  p1_camera: (args: P1CameraInput, x_aglit_ai_tool_reason: string, options?: ToolExecutionMetaOptions): Promise<ToolExecutionResult<P1CameraOutput>> =>
    executeTool({
      toolName: 'p1_camera',
      args,
      x_aglit_ai_tool_reason,
      ...options,
    }),
  /**
   * Chat
   * @param args - Tool arguments
   * @param x_aglit_ai_tool_reason - Required reason for this tool execution
   * @param options - Additional execution options (agentId, sessionId, etc.)
   */
  p1_chat: (args: P1ChatInput, x_aglit_ai_tool_reason: string, options?: ToolExecutionMetaOptions): Promise<ToolExecutionResult<P1ChatOutput>> =>
    executeTool({
      toolName: 'p1_chat',
      args,
      x_aglit_ai_tool_reason,
      ...options,
    }),
  /**
   * Code
   * @param args - Tool arguments
   * @param x_aglit_ai_tool_reason - Required reason for this tool execution
   * @param options - Additional execution options (agentId, sessionId, etc.)
   */
  p1_code: (args: P1CodeInput, x_aglit_ai_tool_reason: string, options?: ToolExecutionMetaOptions): Promise<ToolExecutionResult<P1CodeOutput>> =>
    executeTool({
      toolName: 'p1_code',
      args,
      x_aglit_ai_tool_reason,
      ...options,
    }),
  /**
   * Codex Browser
   * @param args - Tool arguments
   * @param x_aglit_ai_tool_reason - Required reason for this tool execution
   * @param options - Additional execution options (agentId, sessionId, etc.)
   */
  p1_codex_browser: (args: P1CodexBrowserInput, x_aglit_ai_tool_reason: string, options?: ToolExecutionMetaOptions): Promise<ToolExecutionResult<P1CodexBrowserOutput>> =>
    executeTool({
      toolName: 'p1_codex_browser',
      args,
      x_aglit_ai_tool_reason,
      ...options,
    }),
  /**
   * Codex Computer
   * @param args - Tool arguments
   * @param x_aglit_ai_tool_reason - Required reason for this tool execution
   * @param options - Additional execution options (agentId, sessionId, etc.)
   */
  p1_codex_computer: (args: P1CodexComputerInput, x_aglit_ai_tool_reason: string, options?: ToolExecutionMetaOptions): Promise<ToolExecutionResult<P1CodexComputerOutput>> =>
    executeTool({
      toolName: 'p1_codex_computer',
      args,
      x_aglit_ai_tool_reason,
      ...options,
    }),
  /**
   * Custom Tool
   * @param args - Tool arguments
   * @param x_aglit_ai_tool_reason - Required reason for this tool execution
   * @param options - Additional execution options (agentId, sessionId, etc.)
   */
  p1_custom: (args: P1CustomInput, x_aglit_ai_tool_reason: string, options?: ToolExecutionMetaOptions): Promise<ToolExecutionResult<P1CustomOutput>> =>
    executeTool({
      toolName: 'p1_custom',
      args,
      x_aglit_ai_tool_reason,
      ...options,
    }),
  /**
   * Desktop
   * @param args - Tool arguments
   * @param x_aglit_ai_tool_reason - Required reason for this tool execution
   * @param options - Additional execution options (agentId, sessionId, etc.)
   */
  p1_desktop: (args: P1DesktopInput, x_aglit_ai_tool_reason: string, options?: ToolExecutionMetaOptions): Promise<ToolExecutionResult<P1DesktopOutput>> =>
    executeTool({
      toolName: 'p1_desktop',
      args,
      x_aglit_ai_tool_reason,
      ...options,
    }),
  /**
   * Device
   * @param args - Tool arguments
   * @param x_aglit_ai_tool_reason - Required reason for this tool execution
   * @param options - Additional execution options (agentId, sessionId, etc.)
   */
  p1_device: (args: P1DeviceInput, x_aglit_ai_tool_reason: string, options?: ToolExecutionMetaOptions): Promise<ToolExecutionResult<P1DeviceOutput>> =>
    executeTool({
      toolName: 'p1_device',
      args,
      x_aglit_ai_tool_reason,
      ...options,
    }),
  /**
   * Draw
   * @param args - Tool arguments
   * @param x_aglit_ai_tool_reason - Required reason for this tool execution
   * @param options - Additional execution options (agentId, sessionId, etc.)
   */
  p1_draw: (args: P1DrawInput, x_aglit_ai_tool_reason: string, options?: ToolExecutionMetaOptions): Promise<ToolExecutionResult<P1DrawOutput>> =>
    executeTool({
      toolName: 'p1_draw',
      args,
      x_aglit_ai_tool_reason,
      ...options,
    }),
  /**
   * Employee
   * @param args - Tool arguments
   * @param x_aglit_ai_tool_reason - Required reason for this tool execution
   * @param options - Additional execution options (agentId, sessionId, etc.)
   */
  p1_employee: (args: P1EmployeeInput, x_aglit_ai_tool_reason: string, options?: ToolExecutionMetaOptions): Promise<ToolExecutionResult<P1EmployeeOutput>> =>
    executeTool({
      toolName: 'p1_employee',
      args,
      x_aglit_ai_tool_reason,
      ...options,
    }),
  /**
   * File
   * @param args - Tool arguments
   * @param x_aglit_ai_tool_reason - Required reason for this tool execution
   * @param options - Additional execution options (agentId, sessionId, etc.)
   */
  p1_file: (args: P1FileInput, x_aglit_ai_tool_reason: string, options?: ToolExecutionMetaOptions): Promise<ToolExecutionResult<P1FileOutput>> =>
    executeTool({
      toolName: 'p1_file',
      args,
      x_aglit_ai_tool_reason,
      ...options,
    }),
  /**
   * iPhone
   * @param args - Tool arguments
   * @param x_aglit_ai_tool_reason - Required reason for this tool execution
   * @param options - Additional execution options (agentId, sessionId, etc.)
   */
  p1_iphone: (args: P1IphoneInput, x_aglit_ai_tool_reason: string, options?: ToolExecutionMetaOptions): Promise<ToolExecutionResult<P1IphoneOutput>> =>
    executeTool({
      toolName: 'p1_iphone',
      args,
      x_aglit_ai_tool_reason,
      ...options,
    }),
  /**
   * Live Streams
   * @param args - Tool arguments
   * @param x_aglit_ai_tool_reason - Required reason for this tool execution
   * @param options - Additional execution options (agentId, sessionId, etc.)
   */
  p1_livestream: (args: P1LivestreamInput, x_aglit_ai_tool_reason: string, options?: ToolExecutionMetaOptions): Promise<ToolExecutionResult<P1LivestreamOutput>> =>
    executeTool({
      toolName: 'p1_livestream',
      args,
      x_aglit_ai_tool_reason,
      ...options,
    }),
  /**
   * MCP
   * @param args - Tool arguments
   * @param x_aglit_ai_tool_reason - Required reason for this tool execution
   * @param options - Additional execution options (agentId, sessionId, etc.)
   */
  p1_mcp: (args: P1McpInput, x_aglit_ai_tool_reason: string, options?: ToolExecutionMetaOptions): Promise<ToolExecutionResult<P1McpOutput>> =>
    executeTool({
      toolName: 'p1_mcp',
      args,
      x_aglit_ai_tool_reason,
      ...options,
    }),
  /**
   * Memory
   * @param args - Tool arguments
   * @param x_aglit_ai_tool_reason - Required reason for this tool execution
   * @param options - Additional execution options (agentId, sessionId, etc.)
   */
  p1_memory: (args: P1MemoryInput, x_aglit_ai_tool_reason: string, options?: ToolExecutionMetaOptions): Promise<ToolExecutionResult<P1MemoryOutput>> =>
    executeTool({
      toolName: 'p1_memory',
      args,
      x_aglit_ai_tool_reason,
      ...options,
    }),
  /**
   * Model
   * @param args - Tool arguments
   * @param x_aglit_ai_tool_reason - Required reason for this tool execution
   * @param options - Additional execution options (agentId, sessionId, etc.)
   */
  p1_model: (args: P1ModelInput, x_aglit_ai_tool_reason: string, options?: ToolExecutionMetaOptions): Promise<ToolExecutionResult<P1ModelOutput>> =>
    executeTool({
      toolName: 'p1_model',
      args,
      x_aglit_ai_tool_reason,
      ...options,
    }),
  /**
   * Music
   * @param args - Tool arguments
   * @param x_aglit_ai_tool_reason - Required reason for this tool execution
   * @param options - Additional execution options (agentId, sessionId, etc.)
   */
  p1_music: (args: P1MusicInput, x_aglit_ai_tool_reason: string, options?: ToolExecutionMetaOptions): Promise<ToolExecutionResult<P1MusicOutput>> =>
    executeTool({
      toolName: 'p1_music',
      args,
      x_aglit_ai_tool_reason,
      ...options,
    }),
  /**
   * Passwords
   * @param args - Tool arguments
   * @param x_aglit_ai_tool_reason - Required reason for this tool execution
   * @param options - Additional execution options (agentId, sessionId, etc.)
   */
  p1_passwords: (args: P1PasswordsInput, x_aglit_ai_tool_reason: string, options?: ToolExecutionMetaOptions): Promise<ToolExecutionResult<P1PasswordsOutput>> =>
    executeTool({
      toolName: 'p1_passwords',
      args,
      x_aglit_ai_tool_reason,
      ...options,
    }),
  /**
   * PDF
   * @param args - Tool arguments
   * @param x_aglit_ai_tool_reason - Required reason for this tool execution
   * @param options - Additional execution options (agentId, sessionId, etc.)
   */
  p1_pdf: (args: P1PdfInput, x_aglit_ai_tool_reason: string, options?: ToolExecutionMetaOptions): Promise<ToolExecutionResult<P1PdfOutput>> =>
    executeTool({
      toolName: 'p1_pdf',
      args,
      x_aglit_ai_tool_reason,
      ...options,
    }),
  /**
   * Photos
   * @param args - Tool arguments
   * @param x_aglit_ai_tool_reason - Required reason for this tool execution
   * @param options - Additional execution options (agentId, sessionId, etc.)
   */
  p1_photos: (args: P1PhotosInput, x_aglit_ai_tool_reason: string, options?: ToolExecutionMetaOptions): Promise<ToolExecutionResult<P1PhotosOutput>> =>
    executeTool({
      toolName: 'p1_photos',
      args,
      x_aglit_ai_tool_reason,
      ...options,
    }),
  /**
   * Profile
   * @param args - Tool arguments
   * @param x_aglit_ai_tool_reason - Required reason for this tool execution
   * @param options - Additional execution options (agentId, sessionId, etc.)
   */
  p1_profile: (args: P1ProfileInput, x_aglit_ai_tool_reason: string, options?: ToolExecutionMetaOptions): Promise<ToolExecutionResult<P1ProfileOutput>> =>
    executeTool({
      toolName: 'p1_profile',
      args,
      x_aglit_ai_tool_reason,
      ...options,
    }),
  /**
   * Remote MCP
   * @param args - Tool arguments
   * @param x_aglit_ai_tool_reason - Required reason for this tool execution
   * @param options - Additional execution options (agentId, sessionId, etc.)
   */
  p1_remote: (args: P1RemoteInput, x_aglit_ai_tool_reason: string, options?: ToolExecutionMetaOptions): Promise<ToolExecutionResult<P1RemoteOutput>> =>
    executeTool({
      toolName: 'p1_remote',
      args,
      x_aglit_ai_tool_reason,
      ...options,
    }),
  /**
   * System
   * @param args - Tool arguments
   * @param x_aglit_ai_tool_reason - Required reason for this tool execution
   * @param options - Additional execution options (agentId, sessionId, etc.)
   */
  p1_system: (args: P1SystemInput, x_aglit_ai_tool_reason: string, options?: ToolExecutionMetaOptions): Promise<ToolExecutionResult<P1SystemOutput>> =>
    executeTool({
      toolName: 'p1_system',
      args,
      x_aglit_ai_tool_reason,
      ...options,
    }),
  /**
   * Task
   * @param args - Tool arguments
   * @param x_aglit_ai_tool_reason - Required reason for this tool execution
   * @param options - Additional execution options (agentId, sessionId, etc.)
   */
  p1_task: (args: P1TaskInput, x_aglit_ai_tool_reason: string, options?: ToolExecutionMetaOptions): Promise<ToolExecutionResult<P1TaskOutput>> =>
    executeTool({
      toolName: 'p1_task',
      args,
      x_aglit_ai_tool_reason,
      ...options,
    }),
  /**
   * Terminal
   * @param args - Tool arguments
   * @param x_aglit_ai_tool_reason - Required reason for this tool execution
   * @param options - Additional execution options (agentId, sessionId, etc.)
   */
  p1_terminal: (args: P1TerminalInput, x_aglit_ai_tool_reason: string, options?: ToolExecutionMetaOptions): Promise<ToolExecutionResult<P1TerminalOutput>> =>
    executeTool({
      toolName: 'p1_terminal',
      args,
      x_aglit_ai_tool_reason,
      ...options,
    }),
  /**
   * Todo
   * @param args - Tool arguments
   * @param x_aglit_ai_tool_reason - Required reason for this tool execution
   * @param options - Additional execution options (agentId, sessionId, etc.)
   */
  p1_todo: (args: P1TodoInput, x_aglit_ai_tool_reason: string, options?: ToolExecutionMetaOptions): Promise<ToolExecutionResult<P1TodoOutput>> =>
    executeTool({
      toolName: 'p1_todo',
      args,
      x_aglit_ai_tool_reason,
      ...options,
    }),
  /**
   * Tool
   * @param args - Tool arguments
   * @param x_aglit_ai_tool_reason - Required reason for this tool execution
   * @param options - Additional execution options (agentId, sessionId, etc.)
   */
  p1_tool: (args: P1ToolInput, x_aglit_ai_tool_reason: string, options?: ToolExecutionMetaOptions): Promise<ToolExecutionResult<P1ToolOutput>> =>
    executeTool({
      toolName: 'p1_tool',
      args,
      x_aglit_ai_tool_reason,
      ...options,
    }),
};

// =============================================================================
// Provider-Specific Exports (with friendly method names)
// =============================================================================

/**
 * p1_agent tools with friendly method names
 */
export const p1_agentTools = {
  /** Agent */
  agent: tools.p1_agent,
};
export const agentTools = p1_agentTools;
/**
 * p1_workspaces tools with friendly method names
 */
export const p1_workspacesTools = {
  /** Workspaces' */
  workspaces: tools.p1_workspaces,
};
export const workspacesTools = p1_workspacesTools;
/**
 * p1_android tools with friendly method names
 */
export const p1_androidTools = {
  /** Android */
  android: tools.p1_android,
};
export const androidTools = p1_androidTools;
/**
 * p1_approvals tools with friendly method names
 */
export const p1_approvalsTools = {
  /** Tool Approvals */
  approvals: tools.p1_approvals,
};
export const approvalsTools = p1_approvalsTools;
/**
 * p1_browser tools with friendly method names
 */
export const p1_browserTools = {
  /** Browser */
  browser: tools.p1_browser,
};
export const browserTools = p1_browserTools;
/**
 * p1_camera tools with friendly method names
 */
export const p1_cameraTools = {
  /** Camera */
  camera: tools.p1_camera,
};
export const cameraTools = p1_cameraTools;
/**
 * p1_chat tools with friendly method names
 */
export const p1_chatTools = {
  /** Chat */
  chat: tools.p1_chat,
};
export const chatTools = p1_chatTools;
/**
 * p1_code tools with friendly method names
 */
export const p1_codeTools = {
  /** Code */
  code: tools.p1_code,
};
export const codeTools = p1_codeTools;
/**
 * p1_codex_browser tools with friendly method names
 */
export const p1_codex_browserTools = {
  /** Codex Browser */
  browser: tools.p1_codex_browser,
};
export const codex_browserTools = p1_codex_browserTools;
/**
 * p1_codex_computer tools with friendly method names
 */
export const p1_codex_computerTools = {
  /** Codex Computer */
  computer: tools.p1_codex_computer,
};
export const codex_computerTools = p1_codex_computerTools;
/**
 * p1_custom tools with friendly method names
 */
export const p1_customTools = {
  /** Custom Tool */
  custom: tools.p1_custom,
};
export const customTools = p1_customTools;
/**
 * p1_desktop tools with friendly method names
 */
export const p1_desktopTools = {
  /** Desktop */
  desktop: tools.p1_desktop,
};
export const desktopTools = p1_desktopTools;
/**
 * p1_device tools with friendly method names
 */
export const p1_deviceTools = {
  /** Device */
  device: tools.p1_device,
};
export const deviceTools = p1_deviceTools;
/**
 * p1_draw tools with friendly method names
 */
export const p1_drawTools = {
  /** Draw */
  draw: tools.p1_draw,
};
export const drawTools = p1_drawTools;
/**
 * p1_employee tools with friendly method names
 */
export const p1_employeeTools = {
  /** Employee */
  employee: tools.p1_employee,
};
export const employeeTools = p1_employeeTools;
/**
 * p1_file tools with friendly method names
 */
export const p1_fileTools = {
  /** File */
  file: tools.p1_file,
};
export const fileTools = p1_fileTools;
/**
 * p1_iphone tools with friendly method names
 */
export const p1_iphoneTools = {
  /** iPhone */
  iphone: tools.p1_iphone,
};
export const iphoneTools = p1_iphoneTools;
/**
 * p1_livestream tools with friendly method names
 */
export const p1_livestreamTools = {
  /** Live Streams */
  livestream: tools.p1_livestream,
};
export const livestreamTools = p1_livestreamTools;
/**
 * p1_mcp tools with friendly method names
 */
export const p1_mcpTools = {
  /** MCP */
  mcp: tools.p1_mcp,
};
export const mcpTools = p1_mcpTools;
/**
 * p1_memory tools with friendly method names
 */
export const p1_memoryTools = {
  /** Memory */
  memory: tools.p1_memory,
};
export const memoryTools = p1_memoryTools;
/**
 * p1_model tools with friendly method names
 */
export const p1_modelTools = {
  /** Model */
  model: tools.p1_model,
};
export const modelTools = p1_modelTools;
/**
 * p1_music tools with friendly method names
 */
export const p1_musicTools = {
  /** Music */
  music: tools.p1_music,
};
export const musicTools = p1_musicTools;
/**
 * p1_passwords tools with friendly method names
 */
export const p1_passwordsTools = {
  /** Passwords */
  passwords: tools.p1_passwords,
};
export const passwordsTools = p1_passwordsTools;
/**
 * p1_pdf tools with friendly method names
 */
export const p1_pdfTools = {
  /** PDF */
  pdf: tools.p1_pdf,
};
export const pdfTools = p1_pdfTools;
/**
 * p1_photos tools with friendly method names
 */
export const p1_photosTools = {
  /** Photos */
  photos: tools.p1_photos,
};
export const photosTools = p1_photosTools;
/**
 * p1_profile tools with friendly method names
 */
export const p1_profileTools = {
  /** Profile */
  profile: tools.p1_profile,
};
export const profileTools = p1_profileTools;
/**
 * p1_remote tools with friendly method names
 */
export const p1_remoteTools = {
  /** Remote MCP */
  remote: tools.p1_remote,
};
export const remoteTools = p1_remoteTools;
/**
 * p1_system tools with friendly method names
 */
export const p1_systemTools = {
  /** System */
  system: tools.p1_system,
};
export const systemTools = p1_systemTools;
/**
 * p1_task tools with friendly method names
 */
export const p1_taskTools = {
  /** Task */
  task: tools.p1_task,
};
export const taskTools = p1_taskTools;
/**
 * p1_terminal tools with friendly method names
 */
export const p1_terminalTools = {
  /** Terminal */
  terminal: tools.p1_terminal,
};
export const terminalTools = p1_terminalTools;
/**
 * p1_todo tools with friendly method names
 */
export const p1_todoTools = {
  /** Todo */
  todo: tools.p1_todo,
};
export const todoTools = p1_todoTools;
/**
 * p1_tool tools with friendly method names
 */
export const p1_toolTools = {
  /** Tool */
  tool: tools.p1_tool,
};
export const toolTools = p1_toolTools;

// Re-export types for convenience
export type { ToolExecutionResult, ToolExecutionMetaOptions } from '../hooks/useToolsAPI';

export default tools;
