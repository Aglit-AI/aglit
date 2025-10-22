import { CallToolResult } from '@aglit-ai/types';

/**
 * Interface for FreeCAD tools
 */
export interface FreeCADTool {
  id: string;
  name: string;
  displayName?: string;
  description: string;
  categories: string[];
  providerId: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, any>;
    required?: string[];
  };
  autoExecute: boolean;
  requiredAppBundleId: string | undefined;
  desktopAppBundleId: string | undefined;
  execute(args: any): Promise<CallToolResult>;
  validateArgs?(args: any): void;
  ensureAppIsRunning?(bundleId: string): Promise<void>;
}

/**
 * FreeCAD Python execution context
 */
export interface FreeCADPythonContext {
  script: string;
  timeout?: number;
  useGUI?: boolean;
  returnType?: 'string' | 'json' | 'number' | 'boolean';
}

/**
 * FreeCAD Python execution result
 */
export interface FreeCADPythonResult {
  success: boolean;
  output: string;
  error?: string;
  executionTime?: number;
}

/**
 * CAD document information
 */
export interface CADDocumentInfo {
  name: string;
  path: string;
  objects: CADObjectInfo[];
  activeObject?: string;
}

/**
 * CAD object information
 */
export interface CADObjectInfo {
  name: string;
  type: string;
  label?: string;
  properties?: Record<string, any>;
}

/**
 * Text modification options
 */
export interface TextModificationOptions {
  searchText?: string;
  replaceText: string;
  objectName?: string;
  caseSensitive?: boolean;
}
