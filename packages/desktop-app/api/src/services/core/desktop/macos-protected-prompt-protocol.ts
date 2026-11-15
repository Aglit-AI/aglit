import type { AccessibilityTreeNode, AccessibilityTreeResponse, SystemPromptReadiness } from '../../tool/first-party-providers/desktop/types';

export type ProtectedPromptTarget = {
  appId: 'com.apple.Passwords' | 'com.apple.SecurityAgent';
  pid: number;
  windowNumber: number;
  maxDepth: number;
};
export function validateProtectedPromptTarget(target: ProtectedPromptTarget): void {
  if (!['com.apple.Passwords', 'com.apple.SecurityAgent'].includes(target.appId) ||
      !Number.isSafeInteger(target.pid) || target.pid <= 1 ||
      !Number.isSafeInteger(target.windowNumber) || target.windowNumber <= 0 || target.windowNumber > 0xffffffff ||
      !Number.isInteger(target.maxDepth) || target.maxDepth < 1 || target.maxDepth > 10)
    throw Error('Exact original protected prompt target required');
}
export function validateProtectedPromptResponse(raw: unknown, target: ProtectedPromptTarget, requestId: string): AccessibilityTreeResponse {
  validateProtectedPromptTarget(target);
  const invalid = () => { throw Error('Invalid protected prompt observation'); };
  const record = (value: unknown): Record<string, unknown> => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
    return value as Record<string, unknown>;
  };
  const exactKeys = (value: Record<string, unknown>, keys: string[]) => {
    if (Object.keys(value).some(key => !keys.includes(key))) invalid();
  };
  const text = (value: unknown, limit = 4096): string => {
    if (typeof value !== 'string' || value.length > limit || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) return invalid();
    return value;
  };
  const response = record(raw);
  exactKeys(response, ['type','requestId','appId','pid','windowId','tree','readiness','localAccount','passwordWindowState']);
  if (response.type !== 'system_prompt' || response.requestId !== requestId ||
      response.appId !== target.appId || response.pid !== target.pid || response.windowId !== target.windowNumber) invalid();
  let visited = 0;
  const tree = (value: unknown, depth: number): AccessibilityTreeNode => {
    if (++visited > 160 || depth > target.maxDepth) return invalid();
    const node = record(value);
    // In particular reject AXValue/description/help or arbitrary native response fields.
    exactKeys(node, ['role','subrole','title','identifier','enabled','frame','children']);
    const result: AccessibilityTreeNode = {role:text(node.role,128),subrole:text(node.subrole,128),title:text(node.title),identifier:text(node.identifier)};
    if (node.enabled !== undefined && node.enabled !== null && typeof node.enabled !== 'boolean') invalid();
    result.enabled = (node.enabled ?? null) as boolean|null;
    if (node.frame !== undefined && node.frame !== null) {
      const frame = record(node.frame);
      exactKeys(frame, ['x','y','width','height']);
      if (!['x','y','width','height'].every(key => typeof frame[key] === 'number' && Number.isFinite(frame[key])) ||
          (frame.width as number) < 0 || (frame.height as number) < 0) invalid();
      result.frame = frame as unknown as NonNullable<AccessibilityTreeNode['frame']>;
    }
    if (!Array.isArray(node.children) || node.children.length > 40 ||
        (node.subrole === 'AXSecureTextField' && node.children.length !== 0)) return invalid();
    result.children = node.children.map(child => tree(child, depth + 1));
    return result;
  };
  const state = response.passwordWindowState;
  if (state !== undefined && (target.appId !== 'com.apple.Passwords' ||
      (state !== 'locked' && state !== 'unlocked'))) invalid();
  if (state === 'unlocked' && response.tree !== undefined && response.tree !== null) invalid();
  const observedTree = state === 'unlocked' ? undefined : tree(response.tree, 1);
  const account = record(response.localAccount);
  exactKeys(account, ['username','fullName']);
  const username = text(account.username,256), fullName = text(account.fullName,256);
  if (!username || !fullName) invalid();
  const readiness = record(response.readiness);
  const keys = ['frontmostProcessMatches','focusedWindowMatches','secureFieldSystemFocused','secureFieldWindowMatches','secureFieldHasValue'];
  exactKeys(readiness, keys);
  if (typeof readiness.frontmostProcessMatches !== 'boolean') invalid();
  for (const key of keys.slice(1)) if (readiness[key] !== undefined && readiness[key] !== null && typeof readiness[key] !== 'boolean') invalid();
  return {success:true,appId:target.appId,windowId:target.windowNumber,tree:observedTree,localAccount:{username,fullName},
    ...(state === 'locked' || state === 'unlocked' ? {systemPromptWindowState:state} : {}),
    systemPromptReadiness:Object.fromEntries(keys.map(key => [key,readiness[key] ?? null])) as unknown as SystemPromptReadiness};
}
