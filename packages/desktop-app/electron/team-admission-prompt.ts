import { app, BaseWindow, dialog, type MessageBoxOptions } from 'electron';
import type { FileStorageManager } from '../api/src/services/core/file-storage-manager';
import { subscribeDeviceChanges } from '../api/src/services/core/device-change-bus';

/**
 * Local approval for a device-signed team admission. This computer trusts a team
 * roster only after a person clicks Approve here; the dialog names the issuing
 * computer and its key fingerprint. Nothing remote can answer it.
 */
let initialized = false;
export function initializeTeamAdmissionPrompt(storage: FileStorageManager, readDeviceId: () => Promise<string | undefined>) {
  if (initialized) return;
  initialized = true;
  let activeDialog: AbortController | undefined;
  let disposed = false;
  const declined = new Set<string>();
  const check = async () => {
    if (disposed || activeDialog) return;
    const deviceId = await readDeviceId();
    if (!deviceId) return;
    const { pendingTeamAdmission, acceptTeamAdmission, declineTeamAdmission } = await import('../api/src/services/remote/team-admission');
    const prompt = await pendingTeamAdmission(storage, deviceId);
    if (!prompt || declined.has(prompt.signature) || activeDialog || disposed) return;
    const controller = new AbortController();
    activeDialog = controller;
    const expiry = setTimeout(() => controller.abort(), Math.max(0, prompt.expiresAt - Date.now()));
    let sheetOwner: BaseWindow | undefined;
    try {
      // A parentless NSAlert runs a modal loop that stalls the guest's health and relay requests.
      // A renderer-free owner also works when the managed runtime has no product window.
      if (process.platform === 'darwin') {
        sheetOwner = new BaseWindow({
          width: 540, height: 320, title: `Join ${prompt.teamName}`, frame: false, transparent: true,
          resizable: false, minimizable: false, maximizable: false, closable: false, show: false,
        });
        app.focus({ steal: true });
        sheetOwner.show();
      }
      const options: MessageBoxOptions = {
        signal: controller.signal,
        type: 'question', title: `${app.getName()} — Join ${prompt.teamName}`,
        message: `Join ${prompt.teamName}?`,
        detail: `${prompt.issuerName} admitted this computer to ${prompt.teamName}. Approve only if you expected this.\n\n` +
          `Admitted by: ${prompt.issuerName}\nComputer ID: ${prompt.issuerDeviceId}\nKey fingerprint: ${prompt.issuerFingerprint}\n\n` +
          `After you approve, this computer trusts the ${prompt.computers - 1} other team computer${prompt.computers === 2 ? '' : 's'} in this roster.`,
        buttons: ['Approve', 'Decline'], defaultId: 1, cancelId: 1, noLink: true,
      };
      const { response } = await (sheetOwner ? dialog.showMessageBox(sheetOwner, options) : dialog.showMessageBox(options));
      if (disposed || controller.signal.aborted || Date.now() >= prompt.expiresAt) return;
      if (response === 0) await acceptTeamAdmission(storage, deviceId, prompt.signature);
      else { declined.add(prompt.signature); await declineTeamAdmission(storage, prompt.signature); }
    } catch (error) {
      console.warn('[TeamAdmission] Local approval was not applied', error instanceof Error ? error.message : 'unknown');
    } finally {
      clearTimeout(expiry);
      if (sheetOwner && !sheetOwner.isDestroyed()) sheetOwner.destroy();
      activeDialog = undefined;
    }
  };
  const run = () => { void check().catch(() => undefined); };
  // A separate API process can receive the offer, so poll as well as listen.
  const release = subscribeDeviceChanges(['team-security'], run);
  const timer = setInterval(run, 15000);
  app.once('before-quit', () => { disposed = true; activeDialog?.abort(); clearInterval(timer); release(); });
  run();
}
