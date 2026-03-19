import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runCreateDocumentAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_microsoft_365:create_document is not implemented yet.',
  };
};
