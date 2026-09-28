import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runRigHumanoidAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_meshy_ai:rig_humanoid is not implemented yet.',
  };
};
