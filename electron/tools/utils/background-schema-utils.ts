/**
 * Background Execution Schema Utilities
 *
 * Provides utilities to add background execution options to tool input schemas
 */

import { ExtendedJSONSchema } from '../../../shared/types/api.js';

/**
 * Standard background execution options that can be added to any tool
 */
export const BACKGROUND_EXECUTION_OPTIONS = {
  run_in_background: {
    type: 'boolean',
    description: 'Whether to run this tool in the background. Allows monitoring progress and prevents hanging.'
  },
  timeout_ms: {
    type: 'number',
    description: 'Timeout in milliseconds. Tool will be cancelled if it takes longer than this.'
  },
  process_id: {
    type: 'string',
    description: 'Optional custom process ID for tracking this background execution'
  }
};

/**
 * Add background execution options to a tool's input schema
 *
 * @param baseSchema - The base tool input schema
 * @param suggestedTimeout - Suggested timeout for this tool type
 * @param backgroundRecommended - Whether background execution is recommended
 * @returns Enhanced schema with background execution options
 */
export function addBackgroundOptions(
  baseSchema: ExtendedJSONSchema,
  suggestedTimeout?: number,
  backgroundRecommended: boolean = false
): ExtendedJSONSchema {
  const enhancedOptions = { ...BACKGROUND_EXECUTION_OPTIONS };

  // Customize timeout description with suggestion
  if (suggestedTimeout) {
    enhancedOptions.timeout_ms = {
      type: 'number',
      description: `Timeout in milliseconds (defaults to ${suggestedTimeout}ms for this tool)`
    };
  }

  // Customize background description with recommendation
  if (backgroundRecommended) {
    enhancedOptions.run_in_background = {
      type: 'boolean',
      description: `Whether to run this tool in the background. Recommended for this tool type to prevent hanging.`
    };
  }

  return {
    ...baseSchema,
    properties: {
      ...baseSchema.properties,
      ...enhancedOptions
    }
  };
}

/**
 * Extract background execution options from tool arguments
 * Returns both the execution options and the cleaned tool arguments
 */
export function extractBackgroundOptions(args: Record<string, any>): {
  executionOptions: {
    run_in_background?: boolean;
    timeout_ms?: number;
    process_id?: string;
  };
  toolArgs: Record<string, any>;
} {
  const { run_in_background, timeout_ms, process_id, ...toolArgs } = args;

  return {
    executionOptions: {
      run_in_background,
      timeout_ms,
      process_id
    },
    toolArgs
  };
}