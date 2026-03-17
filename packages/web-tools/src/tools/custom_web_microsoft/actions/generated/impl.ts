import { runToolAction as runMicrosoft365ToolAction } from '../../../custom_web_microsoft_365/actions/generated/impl';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  return (await runMicrosoft365ToolAction(context)) as GeneratedActionResult;
};
