import { createHash, randomUUID } from 'crypto';
import { container } from 'tsyringe';
import { DesktopService } from '../../../core/desktop-automation-service';
import { dispatchMacWebRtcInput } from '../../../core/desktop/macos-webrtc-input-worker';
import type { AccessibilityTreeNode, DesktopWindow } from '../desktop/types';
import type { ToolExecutionContext } from '../../tool-provider-types';
import { readManagedSystemCredential } from '../system/tools/passwords-tool';
import { readCustomerGuestLocalOwner } from '../../../user/customer-guest-local-owner';

type PromptSnapshot = {
  window: DesktopWindow;
  fingerprint: string;
  message: string;
  kind: 'macos_keychain' | 'macos_authorization';
  passwordField: AccessibilityTreeNode;
  approveButton: AccessibilityTreeNode;
  denyButton?: AccessibilityTreeNode;
};
type Challenge = { agentId: string; sessionId: string; expiresAt: number; snapshot: PromptSnapshot };

const challenges = new Map<string, Challenge>();
const promptLifetimeMs = 30_000;
const promptAppId = 'com.apple.SecurityAgent';
const center = (node: AccessibilityTreeNode): { x: number; y: number } | null => {
  const frame = node.frame;
  if (!frame || ![frame.x, frame.y, frame.width, frame.height].every(Number.isFinite) ||
      frame.width < 1 || frame.height < 1) return null;
  return { x: Math.round(frame.x + frame.width / 2), y: Math.round(frame.y + frame.height / 2) };
};
const nodes = (root: AccessibilityTreeNode): AccessibilityTreeNode[] =>
  [root, ...(root.children ?? []).flatMap(nodes)];
const label = (node: AccessibilityTreeNode): string =>
  [node.title, node.description, node.value, node.help].filter(Boolean).join(' ').trim();
const buttonLabel = (node: AccessibilityTreeNode): string =>
  [node.title, node.description, node.help].find(value => typeof value === 'string' && value.trim())?.trim() ?? '';
const sameFrame = (a: AccessibilityTreeNode['frame'], b: DesktopWindow['bounds']): boolean =>
  Boolean(a && Math.abs(a.x - b.x) <= 2 && Math.abs(a.y - b.y) <= 2 &&
    Math.abs(a.width - b.width) <= 2 && Math.abs(a.height - b.height) <= 2);

/** Exact, guest-local SecurityAgent keychain prompts only. No caller-chosen PID, window or credential. */
export class SystemPromptService {
  private async snapshot(): Promise<PromptSnapshot | null> {
    if (process.platform !== 'darwin' || process.env.AGLIT_LOCAL_GUEST !== '1') return null;
    const desktop = container.resolve(DesktopService);
    const windows = (await desktop.getWindows(promptAppId)).filter(window =>
      window.appId === promptAppId && Number.isSafeInteger(window.id) && window.id > 0 &&
      Number.isSafeInteger(window.ownerProcessId) && Number(window.ownerProcessId) > 0);
    if (windows.length !== 1) return null;
    const window = windows[0];
    const inspected = await desktop.getAccessibilityTree({ appId: promptAppId,
      processName: window.ownerName, windowId: window.id,
      maxDepth: 5, includeAttributes: true });
    // SecurityAgent's AX window has no numeric ID on macOS Tahoe. Bind its sole
    // front AX window to the CG window by exact frame when AX reports ID zero.
    if (!inspected?.success || !inspected.tree ||
      (inspected.windowId !== window.id &&
       !(inspected.windowId === 0 && sameFrame(inspected.tree.frame, window.bounds)))) return null;
    const tree = nodes(inspected.tree);
    const visibleLabels = tree.filter(node => !/text(field|area)/i.test(`${node.role} ${node.subrole}`))
      .map(label).filter(Boolean);
    const visibleText = [window.title, ...visibleLabels].join(' ');
    const kind = /keychain/i.test(visibleText) && /login/i.test(visibleText) && /Aglit/i.test(visibleText)
      ? 'macos_keychain' : /wants to make changes\./i.test(visibleText) &&
        /Enter your password to allow this\./i.test(visibleText)
        ? 'macos_authorization' : null;
    if (!kind) return null;
    const passwordFields = tree.filter(node => /secure/i.test(`${node.role} ${node.subrole}`) && center(node));
    const buttons = tree.filter(node => /button/i.test(node.role ?? '') && node.enabled !== false && center(node));
    const approveButtons = buttons.filter(node =>
      (kind === 'macos_keychain' ? /^allow$/i : /^ok$/i).test(buttonLabel(node)));
    if (passwordFields.length !== 1 || approveButtons.length !== 1) return null;
    const denyButtons = buttons.filter(node =>
      (kind === 'macos_keychain' ? /^deny$/i : /^cancel$/i).test(buttonLabel(node)));
    const fingerprint = createHash('sha256').update(JSON.stringify({ pid: window.ownerProcessId,
      windowId: window.id, kind, labels: visibleLabels, passwordFrame: passwordFields[0].frame,
      approveFrame: approveButtons[0].frame, denyFrame: denyButtons[0]?.frame })).digest('hex');
    return { window, fingerprint, message: visibleText.slice(0, 2000), kind, passwordField: passwordFields[0], approveButton: approveButtons[0],
      denyButton: denyButtons.length === 1 ? denyButtons[0] : undefined };
  }

  async inspect(context: ToolExecutionContext) {
    context.abortSignal?.throwIfAborted();
    const snapshot = await this.snapshot();
    if (!snapshot) return { success: false, reason: process.platform === 'win32'
      ? 'secure_desktop_unavailable' : 'no_supported_prompt' };
    const challengeId = randomUUID();
    const expiresAt = Date.now() + promptLifetimeMs;
    for (const [id, value] of challenges) {
      if (value.expiresAt <= Date.now() || value.agentId === context.agentId && value.sessionId === context.sessionId)
        challenges.delete(id);
    }
    if (challenges.size >= 256) challenges.delete(challenges.keys().next().value!);
    challenges.set(challengeId, { agentId: context.agentId!, sessionId: context.sessionId!,
      expiresAt, snapshot });
    return { success: true, challenge_id: challengeId, expires_at: expiresAt,
      platform: 'mac', kind: snapshot.kind, message: snapshot.message,
      responses: snapshot.denyButton ? ['allow_once', 'deny'] : ['allow_once'] };
  }

  async respond(challengeId: string, response: 'allow_once' | 'deny', context: ToolExecutionContext,
    assertAuthorized: () => Promise<void>) {
    const challenge = challenges.get(challengeId);
    challenges.delete(challengeId); // A challenge is single use, including failed attempts.
    if (!challenge || challenge.expiresAt <= Date.now() || challenge.agentId !== context.agentId ||
        challenge.sessionId !== context.sessionId) throw Error('System prompt challenge expired or changed.');
    context.abortSignal?.throwIfAborted();
    const fresh = await this.snapshot();
    if (!fresh || fresh.fingerprint !== challenge.snapshot.fingerprint) throw Error('System prompt changed.');
    const desktop = container.resolve(DesktopService);
    const pid = Number(fresh.window.ownerProcessId);
    const click = async (node: AccessibilityTreeNode) => {
      const point = center(node);
      if (!point) throw Error('System prompt control unavailable.');
      const result = await desktop.clickInProcess(pid, point.x, point.y, 'left', { windowNumber: fresh.window.id });
      if (!result.success) throw Error('System prompt input unavailable.');
    };
    if (response === 'deny') {
      if (!fresh.denyButton) throw Error('System prompt deny control unavailable.');
      await assertAuthorized();
      await click(fresh.denyButton);
    } else {
      const owner = readCustomerGuestLocalOwner();
      const credential = owner?.kind === 'customer-local-guest-owner-v1'
        ? null : await readManagedSystemCredential(null, context);
      if (!owner && !credential) throw Error('Assigned guest system credential is not configured.');
      await assertAuthorized();
      await click(fresh.passwordField);
      context.abortSignal?.throwIfAborted();
      try {
        await dispatchMacWebRtcInput({ type: 'systemPromptPassword', pid, windowNumber: fresh.window.id,
          ...(credential ? { text: credential.password } : {}) });
      } catch {
        throw Error('System prompt credential delivery unavailable.');
      }
      context.abortSignal?.throwIfAborted();
      const beforeAllow = await this.snapshot();
      if (!beforeAllow || beforeAllow.fingerprint !== fresh.fingerprint)
        throw Error('System prompt changed after credential entry.');
      await assertAuthorized();
      await click(fresh.approveButton);
    }
    let remaining: DesktopWindow | null = null;
    for (let attempt = 0; attempt < 10; attempt++) {
      context.abortSignal?.throwIfAborted();
      remaining = await desktop.getWindowById(fresh.window.id, promptAppId);
      if (!remaining) break;
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    if (remaining) throw Error('System prompt remained open; operation unverified.');
    return { success: true, prompt_dismissed: true, operation_verified: false,
      kind: fresh.kind, response };
  }
}
