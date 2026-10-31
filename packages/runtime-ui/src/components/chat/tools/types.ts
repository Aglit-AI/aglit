/**
 * Tool preview types - strongly typed based on generated tool schemas
 */
import { TypedToolId, ToolInput, ToolOutput } from '@aglit-ai/types';
import React from 'react';

/** Props for tool request previews - shows tool arguments before/during execution */
export interface ToolRequestProps<T extends TypedToolId = TypedToolId> {
  toolId: T;
  args: ToolInput<T>;
}

/** Props for tool response previews - shows tool result after execution */
export interface ToolResponseProps<T extends TypedToolId = TypedToolId> {
  toolId: T;
  args: ToolInput<T>;
  result: ToolOutput<T> | null;
  isError: boolean;
  /** Raw _meta from execution record - contains frames, windowId, etc. */
  meta?: Record<string, unknown>;
}

/** Frame captured by the streaming interceptor */
export interface CapturedFrame {
  path?: string;
  timestamp?: number;
  streamId?: string;
}

/** Common metadata fields available in tool execution _meta */
export interface ToolExecutionMeta {
  windowId?: string;
  appId?: string;
  beforeFrame?: CapturedFrame;
  afterFrame?: CapturedFrame;
  latestFrame?: CapturedFrame;
  result?: Record<string, unknown>;
  [key: string]: unknown;
}

/**
 * Extract typed result from execution meta.
 * First-party tools nest data in _meta.result
 */
export function extractResult<T>(meta?: Record<string, unknown>): T | null {
  if (!meta) return null;

  // First-party tools nest data in _meta.result
  if (meta.result && typeof meta.result === 'object') {
    return meta.result as T;
  }

  // Maybe data is directly on meta
  const dataKeys = Object.keys(meta).filter(
    k =>
      !['windowId', 'toolName', 'streamId', 'beforeFrame', 'afterFrame', 'latestFrame'].includes(k)
  );
  if (dataKeys.length > 0) {
    return meta as unknown as T;
  }

  return null;
}

/**
 * Get screenshot/frame path from meta
 */
export function getFramePath(meta?: Record<string, unknown>, preferBefore = false): string | null {
  if (!meta) return null;

  const beforeFrame = meta.beforeFrame as CapturedFrame | undefined;
  const afterFrame = meta.afterFrame as CapturedFrame | undefined;
  const latestFrame = meta.latestFrame as CapturedFrame | undefined;

  if (preferBefore && beforeFrame?.path) {
    return beforeFrame.path;
  }

  return afterFrame?.path || latestFrame?.path || beforeFrame?.path || null;
}

/** Type for tool request component */
export type ToolRequestComponent = React.ComponentType<{
  args: Record<string, unknown>;
}>;

/** Type for tool response component */
export type ToolResponseComponent = React.ComponentType<{
  args: Record<string, unknown>;
  result?: unknown;
  isError?: boolean;
  _meta?: Record<string, unknown>;
}>;

/**
 * Complete mapping of all tool IDs to their request/response components.
 * This ensures exhaustive coverage of all tools.
 */
export type ToolComponentMap = {
  [K in TypedToolId]: {
    request: ToolRequestComponent;
    response: ToolResponseComponent;
  };
};
