import type { GeneratedActionContext, GeneratedActionResult } from './types';
import { runToolAction } from './impl';

export const runViewDomainsAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => runToolAction(context);
