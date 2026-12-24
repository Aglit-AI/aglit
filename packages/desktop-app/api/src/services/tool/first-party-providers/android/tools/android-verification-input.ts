import { container } from 'tsyringe';
import { DEFAULT_DESKTOP_APP_PROFILE_IDS } from '@aglit-ai/types';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { DesktopService } from '../../../../core/desktop-automation-service';
import { FileStorageManager } from '../../../../core/file-storage-manager';
import { OAuthStorageHelper, type UnifiedOAuthStorage } from '../../../../core/oauth-storage-schema';
import { EmployeeManagementService } from '../../../../agent/employee-management-service';
import { DesktopAppProfileService } from '../../../../profile/desktop-app-profile-service';
import { RemoteSessionService } from '../../../../remote/remote-session-service';
import type { AccessibilityTreeNode } from '../../desktop/types';

const packages: Record<string, string> = {
  'ai.aglit.desktop': 'ai.aglit.mobile',
  'ai.aglit.desktop.staging': 'ai.aglit.mobile.staging',
  'ai.aglit.desktop.dev': 'ai.aglit.mobile.dev',
};
const custody = globalThis as typeof globalThis & { __AGLIT_ANDROID_VERIFICATION_ATTEMPTS__?: Map<string, number> };
const attempted = custody.__AGLIT_ANDROID_VERIFICATION_ATTEMPTS__ ??= new Map<string, number>();

/** Only the current numeric editor is inspected. Never return its text. */
export function androidVerificationEditor(method: string, windows: string, packageName: string): string {
  const focused = windows.match(/mCurrentFocus=[^\r\n]+/)?.[0];
  if (!focused?.includes(packageName + '/')) throw Error('verification_target_not_focused');
  const start = method.search(/\b(?:mCurAttribute|mCurrentTextBoxAttribute)\s*[:=]/);
  if (start < 0) throw Error('verification_editor_unavailable');
  const tail = method.slice(start, start + 2048);
  const next = tail.slice(1).search(/\n\s{0,4}m[A-Z]/);
  const editor = next < 0 ? tail : tail.slice(0, next + 1);
  const owner = editor.match(/\bpackageName=([^\s,}]+)/)?.[1];
  const type = editor.match(/\binputType=(0x[0-9a-f]+|[0-9]+)/i)?.[1];
  if (owner !== packageName || !type || (Number(type) & 0xf) !== 2)
    throw Error('verification_numeric_editor_required');
  const client = method.match(/\bmCurClient=[^\r\n]+/)?.[0];
  if (!client || /\bnull\b/.test(client)) throw Error('verification_editor_unavailable');
  return JSON.stringify([focused, client, editor]);
}

function texts(node: AccessibilityTreeNode | null | undefined, output: string[] = []): string[] {
  if (!node) return output;
  for (const value of [node.title, node.value, node.description]) if (typeof value === 'string') output.push(value);
  for (const child of node.children ?? []) texts(child, output);
  return output;
}

/** A protected same-host transfer: the code never crosses a tool argument/result,
 * file, clipboard, subprocess argv, or screenshot boundary. The normal phone
 * verification form still validates the code and its requesting identity. */
export async function fillRevealedAndroidVerification(options: {
  sourceAppId: string;
  sourceWindowId: number;
  allowVisibleInput: boolean;
  context: ToolExecutionContext;
  assertCurrent: () => Promise<void>;
  readEditor: (packageName: string) => Promise<string>;
  writeCode: (code: string) => Promise<void>;
}): Promise<{ status: 'filled'; package_name: string }> {
  const { sourceAppId, sourceWindowId, context } = options;
  const packageName = Object.hasOwn(packages, sourceAppId) ? packages[sourceAppId] : undefined;
  if (process.platform !== 'darwin' || !packageName || !Number.isSafeInteger(sourceWindowId) || sourceWindowId <= 0 ||
      options.allowVisibleInput !== true || !context.employeeId || !context.sessionId)
    throw Error('verification_source_and_visible_input_required');
  const desktop = container.resolve(DesktopService);
  const sessions = container.resolve(RemoteSessionService);
  const storage = container.resolve(FileStorageManager);
  const owner = await storage.get<UnifiedOAuthStorage>(OAuthStorageHelper.STORAGE_KEY, 'sessions');
  const email = owner && OAuthStorageHelper.getMostRecentSession(owner)?.user?.email?.trim().toLowerCase();
  if (!email) throw Error('verification_owner_unavailable');
  const authorize = async () => {
    context.abortSignal?.throwIfAborted();
    await options.assertCurrent();
    const employee = await container.resolve(EmployeeManagementService).getAgent(context.employeeId!);
    if (!employee) throw Error('verification_owner_unavailable');
    const security = employee.securityConfig ?? (employee as any).security;
    const profile = await container.resolve(DesktopAppProfileService).getProfile(
      security?.desktopAppProfileId ?? DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP);
    const allowed = profile?.settings.securitySettings.allowedAppIds;
    if (!allowed?.some(id => id === '*' || id.toLowerCase() === sourceAppId))
      throw Error('verification_source_not_authorized');
    const current = await storage.get<UnifiedOAuthStorage>(OAuthStorageHelper.STORAGE_KEY, 'sessions');
    if (!current || OAuthStorageHelper.getMostRecentSession(current)?.user?.email?.trim().toLowerCase() !== email)
      throw Error('verification_owner_changed');
  };
  await authorize();
  const original = (await desktop.getWindows(sourceAppId)).filter(window =>
    window.appId === sourceAppId && window.id === sourceWindowId);
  const window = original.length === 1 ? original[0] : undefined;
  const pid = window?.ownerProcessId;
  if (!window || !pid || !window.title.includes('Approve remote device') || !window.title.includes('Aglit mobile'))
    throw Error('verification_source_window_unavailable');
  const read = async () => {
    await authorize();
    const live = (await desktop.getWindows(sourceAppId)).filter(item => item.appId === sourceAppId && item.id === sourceWindowId);
    if (live.length !== 1 || live[0].ownerProcessId !== pid || live[0].title !== window.title)
      throw Error('verification_source_changed');
    const state = await desktop.getAccessibilityTree({ appId: sourceAppId, windowId: sourceWindowId,
      processId: pid, processName: window.ownerName, maxDepth: 7, includeAttributes: true });
    if (!state?.success || state.appId !== sourceAppId || state.windowId !== sourceWindowId)
      throw Error('verification_source_unavailable');
    const values = texts(state.tree);
    if ((!values.includes('Enter this code on Aglit mobile to approve Remote Control.') &&
        !values.includes('Enter this code on Aglit mobile to approve Anywhere Access.')) || !values.includes(email))
      throw Error('verification_source_not_revealed');
    const codes = [...new Set(values.filter(value => /^[0-9]{6}$/.test(value)))];
    if (codes.length !== 1) throw Error('verification_source_ambiguous');
    const matches = (await sessions.readApprovalChallenges()).filter(challenge => challenge.status === 'pending' &&
      challenge.userEmail.trim().toLowerCase() === email && challenge.code === codes[0] &&
      challenge.deviceLabel === 'Aglit mobile' && /Android/i.test(challenge.userAgent ?? '') &&
      Date.parse(challenge.expiresAt) > Date.now() + 5000);
    if (matches.length !== 1) throw Error('verification_challenge_changed');
    return matches[0];
  };
  const challenge = await read();
  for (const [id, expiry] of attempted) if (expiry <= Date.now()) attempted.delete(id);
  if (attempted.has(challenge.challengeId)) throw Error('verification_input_already_attempted');
  if (attempted.size >= 128) throw Error('verification_input_capacity_reached');
  const editor = await options.readEditor(packageName);
  const fresh = await read();
  if (fresh.challengeId !== challenge.challengeId || fresh.code !== challenge.code ||
      await options.readEditor(packageName) !== editor) throw Error('verification_target_changed');
  await authorize();
  // Reserve before input. Cancellation or an uncertain write must never replay a code.
  if (attempted.has(challenge.challengeId) || Date.parse(challenge.expiresAt) <= Date.now() + 15000)
    throw Error('verification_challenge_changed');
  attempted.set(challenge.challengeId, Date.parse(challenge.expiresAt));
  await options.writeCode(challenge.code!);
  await authorize();
  return { status: 'filled', package_name: packageName };
}
