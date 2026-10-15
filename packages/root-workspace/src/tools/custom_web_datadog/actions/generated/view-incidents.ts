import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runViewIncidentsAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_datadog:view_incidents is not implemented yet.',
  };
};
