import type { RuntimeSupervisorStatusResponse } from '../deploy/runtime-generation-supervisor';
import { getLocalSdkAuthorizationHeaders } from '../sdk/local-sdk-authorization';
import { PathManager } from '../../utils/path-manager';
import { publicDesktopTransfer } from './public-desktop-transfer';
import { assertDesktopDownloadCapacity } from './public-desktop-download-capacity';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { app, dialog, shell, BrowserWindow, session } from 'electron';
import { EventEmitter } from 'events';
import { desktopReleaseRepository, publicDesktopRelease, downloadPublicDesktopRelease } from './public-desktop-release';
import type { ReleaseReceipt } from '../../../../../../scripts/deploy/github-package-contract.cjs';
import { FileStorageManager } from './file-storage-manager';
import { getDesktopBuildInfo } from '../../build-info';
import { writePublicUpdatePollEvent } from '../../../../../../scripts/deploy/public-update-poll-journal.cjs';

const VERSION_FILE = 'last-version.txt';
const DEFAULT_MAX_UPDATE_DOWNLOAD_BYTES = 3 * 1024 ** 3;
const DEFAULT_MAX_MAC_FULL_UPDATE_BYTES = 1536 * 1024 ** 2;
const UPDATE_INTERVAL_MS = 5 * 60 * 1000;

type PublicDesktopRelease = Awaited<ReturnType<typeof publicDesktopRelease>>;
export type PipelineControllerInstalledHandoff = {
  receipt: {version:1;drainId:string;stateSha256:string;closedAt:string};
  resume():Promise<void>;
};
export type PipelineControllerActivationGuard = (updateKey: string) => Promise<PipelineControllerInstalledHandoff | undefined>;
export interface UpdateInfo {
  version: string;
  releaseNotes?: string | Array<{ note: string | null }> | null;
  releaseName?: string | null;
  releaseDate?: string | null;
  isRequired?: boolean;
  files?: Array<{ url?: string; size?: number; path?: string }>;
}
export interface UpdateProgress {
  bytesPerSecond: number;
  percent: number;
  transferred: number;
  total: number;
}

// Legacy updater surface retained for existing callers. Desktop installation and
// updates now belong exclusively to the CLI paired-release transaction.
export class AutoUpdaterService extends EventEmitter {
  private mainWindow: BrowserWindow | null = null;
  private readonly storageManager?: FileStorageManager;
  private updateDownloaded = false;
  private isChecking = false;
  private autoUpdaterEnabled = false;
  private updateCheckTimer: NodeJS.Timeout | null = null;
  private availableVersion: string | null = null;
  private availableUpdateInfo: UpdateInfo | null = null;
  private availableUpdateSizeBytes: number | null = null;
  private maxUpdateDownloadBytes = this.resolveMaxUpdateDownloadBytes();
  private maxMacFullUpdateBytes = this.resolveMaxMacFullUpdateBytes();
  private currentCheckPromise: Promise<void> | null = null;
  private currentDownloadPromise: Promise<void> | null = null;
  private currentPromotionPromise: Promise<void> | null = null;
  private isDownloadingUpdate = false;
  private startupAutoUpdateTriggered = false;
  private managedPublicUpdate: { archivePath: string; receipt: ReleaseReceipt } | null = null;
  private managedPromotionGenerationId: string | null = null;
  private managedPromotionSent = false;
  private automaticInstallInFlight = false;

  constructor(storageManager?: FileStorageManager) {
    super();
    this.storageManager = storageManager;
    // Desktop adoption belongs to the CLI's paired release transaction.
    this.autoUpdaterEnabled = false;
  }

  private pipelineControllerStandaloneQualification?:()=>boolean;

  public setPipelineControllerStandaloneQualification(qualify:()=>boolean):void {
    if(this.pipelineControllerStandaloneQualification)throw new Error('Native app qualification is already installed.');
    this.pipelineControllerStandaloneQualification=qualify;
  }

  private pipelineControllerActivationGuard?: PipelineControllerActivationGuard;

  /** Native-main composition only. This grants no renderer or remote operation. */
  public setPipelineControllerActivationGuard(guard: PipelineControllerActivationGuard): void {
    if (this.pipelineControllerActivationGuard) throw new Error('Pipeline activation guard is already installed.');
    this.pipelineControllerActivationGuard = guard;
  }

  public createPipelineControllerUpdateAdapter() {
    return {
      qualify: () => this.qualifyPipelineControllerParent(),
      current: () => ({version:app.getVersion(),sourceCommit:getDesktopBuildInfo()?.gitCommit ?? undefined}),
      stage: async () => {
        if (!this.autoUpdaterEnabled) return null;
        if (!this.isSupervisedRuntimeUpdate() || !await this.isServingUpdaterOwner())
          throw new Error('Original serving native supervisor is required for controller bootstrap adoption.');
        await this.downloadUpdate();
        const update = this.managedPublicUpdate;
        if (!update) return null;
        return {id:crypto.createHash('sha256').update(JSON.stringify(update.receipt)).digest('hex'),
          version:update.receipt.version,sourceCommit:update.receipt.sourceCommit};
      },
      promote: async (candidate:{id:string;version:string;sourceCommit:string}) => {
        const update=this.managedPublicUpdate;
        if (!update || candidate.id!==crypto.createHash('sha256').update(JSON.stringify(update.receipt)).digest('hex') ||
            candidate.version!==update.receipt.version || candidate.sourceCommit!==update.receipt.sourceCommit)
          throw new Error('Staged signed controller package changed.');
        await this.activatePublicUpdate();
        if (this.managedPublicUpdate) throw new Error('Installed controller activation has not been verified.');
        return {verified:true as const,version:candidate.version,sourceCommit:candidate.sourceCommit};
      },
    };
  }

  public setMainWindow(window: BrowserWindow): void { this.mainWindow = window; }

  private isSupervisedRuntimeUpdate(): boolean {
    return process.env.AGLIT_SUPERVISED_GENERATION === '1' && ['darwin', 'win32'].includes(process.platform);
  }

  private automaticInstallEnabled(): boolean {
    return !['0', 'false', 'no'].includes((process.env.AGLIT_AUTO_INSTALL_UPDATES || '').trim().toLowerCase());
  }

  private toError(error: unknown): Error { return error instanceof Error ? error : new Error(String(error)); }

  private async fetchPublicRelease(): Promise<PublicDesktopRelease> {
    if (!this.autoUpdaterEnabled) throw new Error('Public desktop updates are disabled for this runtime.');
    try { return await publicDesktopRelease(process.platform === 'darwin' ? 'mac' : 'win'); }
    catch (error) {
      const code = (error as {code?: string})?.code;
      if (code?.startsWith('NPM_') && code.slice(4) === 'RUNTIME_QUALIFICATION_UNAVAILABLE')
        throw new Error('The published Desktop update is missing its native qualification package. The installed runtime is preserved.');
      throw error;
    }
  }

  private async openPublicReleases(): Promise<boolean> {
    try { await shell.openExternal('https://www.npmjs.com/package/@aglit-ai/cli'); return true; }
    catch (error) { this.emitUpdateError(this.toError(error)); return false; }
  }

  private async openPublicManualDownload(): Promise<boolean> {
    try {
      const { packageUrl } = await this.fetchPublicRelease();
      await shell.openExternal(packageUrl); return true;
    } catch (error) { this.emitUpdateError(this.toError(error)); return false; }
  }

  public async checkForUpdates(): Promise<void> {
    throw new Error('Desktop updates are managed by the Aglit CLI. Run aglit update.');
  }

  private async checkForUpdatesForTrigger(trigger: 'startup' | 'interval' | 'manual', scheduledAt: number): Promise<void> {
    if (!this.autoUpdaterEnabled || this.isDownloadingUpdate) return;
    if (this.currentCheckPromise) return this.currentCheckPromise;
    const check = this.performUpdateCheck(trigger, scheduledAt); this.currentCheckPromise = check;
    try { await check; } finally { this.currentCheckPromise = null; }
  }

  private async performUpdateCheck(trigger: 'startup' | 'interval' | 'manual', scheduledAt: number): Promise<void> {
    const event = { package: 'desktop-app' as const, cycleId: crypto.randomUUID(), trigger, scheduledAt, startedAt: Date.now(),
      installedVersion: app.getVersion(), installedSourceCommit: getDesktopBuildInfo()?.gitCommit,
      repository: '' };
    let lookupCompleted = false;
    try {
      event.repository = desktopReleaseRepository();
      void writePublicUpdatePollEvent(PathManager.getUserDataPath(), { ...event, outcome: 'started' });
      this.emitCheckingForUpdate();
      const { asset, receipt, packageUrl } = await this.fetchPublicRelease();
      lookupCompleted = true;
      void writePublicUpdatePollEvent(PathManager.getUserDataPath(), { ...event, completedAt: Date.now(),
        outcome: this.isNewerThanCurrentVersion(receipt.version) ? 'available' : 'current', receiptVersion: receipt.version,
        receiptSourceCommit: receipt.sourceCommit, receiptSha256: crypto.createHash('sha256').update(JSON.stringify(receipt)).digest('hex') });
      if (this.managedPublicUpdate && this.compareVersions(receipt.version, this.managedPublicUpdate.receipt.version) <= 0) {
        this.isChecking = false; return;
      }
      if (!this.isNewerThanCurrentVersion(receipt.version)) {
        this.emitUpdateNotAvailable({ version: receipt.version }); return;
      }
      this.emitUpdateAvailable({ version: receipt.version, files: [{ url: packageUrl, size: asset.size }] });
      // A newer offer never discards an older verified pending download.
      this.updateDownloaded = this.managedPublicUpdate !== null;
    } catch (error) {
      if (!lookupCompleted) void writePublicUpdatePollEvent(PathManager.getUserDataPath(), { ...event, completedAt: Date.now(), outcome: 'unavailable',
        httpStatus: (error as { status?: number } | null)?.status });
      this.emitUpdateError(this.toError(error));
    }
  }

  public async downloadUpdate(_options?: { isRetry?: boolean }): Promise<void> {
    if (!this.autoUpdaterEnabled) throw new Error('Desktop updates are managed by the Aglit CLI. Run aglit update.');
    if (this.currentDownloadPromise) return this.currentDownloadPromise;
    const download = (async () => {
      if (this.currentPromotionPromise) await this.currentPromotionPromise;
      if (this.managedPromotionSent) { await this.activatePublicUpdate(); return; }
      await this.downloadPublicUpdate();
    })();
    this.currentDownloadPromise = download;
    try { await download; } finally { this.currentDownloadPromise = null; }
  }

  private async downloadPublicUpdate(): Promise<void> {
    this.isDownloadingUpdate = true;
    let transfer: ReturnType<typeof publicDesktopTransfer> | undefined;
    let transferVerified = false;
    try {
      const release = await this.fetchPublicRelease();
      const { asset: inspected, receipt } = release;
      if (this.managedPublicUpdate && this.compareVersions(receipt.version, this.managedPublicUpdate.receipt.version) <= 0) return;
      if (!this.isNewerThanCurrentVersion(receipt.version)) {
        this.emitUpdateNotAvailable({ version: receipt.version }); return;
      }
      this.availableUpdateSizeBytes = inspected.size;
      if (!this.shouldAllowAutoDownload()) { await this.showManualDownloadDialog(); return; }
      transfer = publicDesktopTransfer(PathManager.getUserDataPath(), receipt.version, inspected.size, progress => {
        this.emit('download-progress', progress); this.sendToRenderer('update-download-progress', progress);
      });
      assertDesktopDownloadCapacity(PathManager.getUserDataPath(), inspected.size);
      const updateRoot = path.join(PathManager.getUserDataPath(), 'deploy', 'managed-updates',
        `${receipt.version}-${crypto.randomUUID()}`);
      const downloadDir = path.join(updateRoot, 'download');
      fs.mkdirSync(downloadDir, { recursive: true, mode: 0o700 });
      const zipPath = path.join(downloadDir, inspected.name);
      const started = Date.now();
      await downloadPublicDesktopRelease(release, zipPath, received => {
        assertDesktopDownloadCapacity(PathManager.getUserDataPath(), 0);
        transfer!.fullProgress({transferred: received, total: inspected.size, percent: received / inspected.size * 100,
          bytesPerSecond: received * 1000 / Math.max(1, Date.now() - started)});
      });
      transfer.fullPayload(inspected.size);
      transferVerified = true;
      this.managedPublicUpdate = { archivePath: zipPath, receipt };
      this.managedPromotionGenerationId = null; this.managedPromotionSent = false;
      this.availableVersion = receipt.version; this.updateDownloaded = true;
      this.emit('update-downloaded', { version: receipt.version });
      this.sendToRenderer('update-downloaded', { version: receipt.version });
    } catch (error) { this.emitUpdateError(this.toError(error)); }
    finally { transfer?.finish(transferVerified); this.isDownloadingUpdate = false; }
    if (this.updateDownloaded && this.automaticInstallEnabled()) await this.tryAutomaticInstall();
  }

  private async activatePublicUpdate(): Promise<void> {
    if (this.currentPromotionPromise) return this.currentPromotionPromise;
    // Set the gate before any durable read/write or network request can yield.
    // Manual IPC and the timer must observe the same native occurrence.
    const operation = this.promotePublicUpdate();
    this.currentPromotionPromise = operation;
    try { await operation; } finally { this.currentPromotionPromise = null; }
  }

  private async promotePublicUpdate(): Promise<void> {
    const update = this.managedPublicUpdate;
    if (!update || !this.storageManager || !this.isSupervisedRuntimeUpdate()) throw new Error('A verified ZIP and preserving native supervisor are required.');
    const host = process.env.AGLIT_RUNTIME_SUPERVISOR_HOST || '127.0.0.1';
    const port = Number(process.env.AGLIT_RUNTIME_SUPERVISOR_PORT);
    if (!['127.0.0.1', 'localhost', '[::1]', '::1'].includes(host) || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('Original local supervisor endpoint is unavailable.');
    }
    const base = `http://${host === '::1' ? '[::1]' : host}:${port}`;
    const headers = { ...getLocalSdkAuthorizationHeaders(), 'Content-Type': 'application/json' };
    const read = async () => {
      const response = await fetch(base + '/__aglit/deploy/status', { headers, signal: AbortSignal.timeout(15000), redirect: 'error' });
      if (!response.ok) throw new Error('Original native supervisor status is unavailable.');
      return response.json() as Promise<RuntimeSupervisorStatusResponse>;
    };
    const state = await read(), supervisor = state.supervisor;
    if (!state.success || !supervisor?.activeGenerationId) throw new Error('Original active native owner is unavailable.');
    const receipt = update.receipt;
    const receiptSha256 = crypto.createHash('sha256').update(JSON.stringify(receipt)).digest('hex');
    this.managedPromotionGenerationId ??= 'public-update-' + receiptSha256.slice(0, 32);
    const generationId = this.managedPromotionGenerationId, attemptKey = 'public-update-' + receiptSha256;
    const previous = await this.storageManager.get<{ generationId: string; receiptSha256: string; sent: boolean }>('deploy', attemptKey);
    if (previous) {
      if (previous.generationId !== generationId || previous.receiptSha256 !== receiptSha256 || typeof previous.sent !== 'boolean') throw new Error('Original native update attempt differs.');
      this.managedPromotionSent ||= previous.sent;
    }
    const record = async (sent: boolean, proof?: unknown) => this.storageManager!.put('deploy', attemptKey,
      { generationId, receiptSha256, sent, ...(proof ? { proof } : {}) });
    const observe = async (current: RuntimeSupervisorStatusResponse['supervisor']): Promise<boolean> => {
      const generation = current?.generations?.[generationId], proof = generation?.publicUpdateBuild;
      if (current?.activeGenerationId !== generationId || generation?.status !== 'ready') return false;
      const asset = receipt.assets[receipt.platform === 'mac' ? 1 : 2];
      if (proof?.sourceCommit !== receipt.sourceCommit || proof.version !== receipt.version || proof.archiveSha256 !== asset.sha256 || !/^[a-f0-9]{64}$/.test(proof.fingerprint)) throw new Error('Native applied update provenance differs.');
      if (!Number.isInteger(generation.mainPort) || generation.mainPort < 1 || generation.mainPort > 65535) throw new Error('Native runtime port is unavailable.');
      const response = await fetch(`http://127.0.0.1:${generation.mainPort}/health`, { headers, signal: AbortSignal.timeout(15000), redirect: 'error' });
      const health = (await response.json()) as { status?: string; generationId?: string; buildInfo?: NonNullable<ReturnType<typeof getDesktopBuildInfo>> & { version?: string } };
      if (!response.ok || health.status !== 'ok' || health.generationId !== generationId || health.buildInfo?.gitCommit !== receipt.sourceCommit || health.buildInfo.version !== receipt.version || health.buildInfo.fingerprint !== proof.fingerprint || health.buildInfo.dirty !== false) throw new Error('Expected native update is not serving.');
      const after = await read();
      if (after.supervisor?.activeGenerationId !== generationId || after.supervisor.generations?.[generationId]?.pid !== generation.pid) throw new Error('Native owner changed during observation.');
      await record(true, { sourceCommit: receipt.sourceCommit, version: receipt.version, fingerprint: proof.fingerprint,
        generationId, pid: generation.pid, verifiedAt: Date.now() });
      this.appendUpdaterInstallTrace('Verified warm public update is serving', { generationId, version: receipt.version, sourceCommit: receipt.sourceCommit });
      this.updateDownloaded = false; this.managedPublicUpdate = null;
      if (process.env.AGLIT_DEPLOY_GENERATION_ID !== generationId && this.updateCheckTimer) { clearInterval(this.updateCheckTimer); this.updateCheckTimer = null; }
      return true;
    };
    if (await observe(supervisor)) return;
    if (this.managedPromotionSent || supervisor.generations?.[generationId]) return;
    if (supervisor.activeGenerationId !== process.env.AGLIT_DEPLOY_GENERATION_ID ||
        supervisor.generations?.[supervisor.activeGenerationId]?.status !== 'ready' ||
        supervisor.generations?.[supervisor.activeGenerationId]?.initialSetup ||
        supervisor.generations?.[supervisor.activeGenerationId]?.pid !== process.pid) {
      throw new Error('Only the qualified serving runtime may initiate its replacement.');
    }
    const controllerHandoff = await this.pipelineControllerActivationGuard?.(receiptSha256);
    if (controllerHandoff && (controllerHandoff.receipt.version!==1 ||
        !/^[a-f0-9]{64}$/.test(controllerHandoff.receipt.stateSha256) ||
        !Number.isFinite(Date.parse(controllerHandoff.receipt.closedAt))))
      throw new Error('Confirmed pipeline worker closure is required for installed bootstrap activation.');
    try {
    await record(true); this.managedPromotionSent = true;
    const updaterPolicy = supervisor.capabilities?.warmUpdaterPolicyVersion === 1
      ? { checksEnabled: true, automaticInstall: this.automaticInstallEnabled() } : undefined;
    // Warm the replacement during existing work. The native owner switches routing
    // only after readiness and retains every old task/native-I/O owner until drain.
    const response = await fetch(base + '/__aglit/deploy/promote', { method: 'POST', headers,
      signal: AbortSignal.timeout(180000), redirect: 'error', body: JSON.stringify({ generationId,
        expectedActiveGenerationId: supervisor.activeGenerationId, completion: 'serving', publicUpdate: update,
        ...(updaterPolicy ? { updaterPolicy } : {}) }) });
    const body = (await response.json()) as { error?: string; success?: boolean };
    if (response.status === 409 && body.error === 'automatic_update_busy') { await record(false); this.managedPromotionSent = false; if (controllerHandoff) { if (!await this.isServingUpdaterOwner()) throw new Error('Original serving parent qualification was lost; pipeline closure remains held.'); await controllerHandoff.resume(); } return; }
    if (!response.ok || body.success !== true) throw new Error('Native activation is unconfirmed; original pending bytes are retained.');
    if (!await observe((await read()).supervisor)) throw new Error('Expected public update is not the active native runtime.');
    } catch (error) {
      // Only a positively unsent request may reopen the old worker. An ambiguous
      // native promotion remains held for its real occurrence to be observed.
      if (!this.managedPromotionSent) if (controllerHandoff) { if (!await this.isServingUpdaterOwner()) throw new Error('Original serving parent qualification was lost; pipeline closure remains held.'); await controllerHandoff.resume(); }
      throw error;
    }
  }

  private async tryAutomaticInstall(): Promise<void> {
    if (!this.updateDownloaded || this.isDownloadingUpdate || !this.automaticInstallEnabled() || this.automaticInstallInFlight || !this.isSupervisedRuntimeUpdate()) return;
    this.automaticInstallInFlight = true;
    try { await this.activatePublicUpdate(); }
    catch (error) { this.emitUpdateError(this.toError(error)); }
    finally { this.automaticInstallInFlight = false; }
  }

  public installUpdate(): boolean {
    if (!this.autoUpdaterEnabled || !this.updateDownloaded || this.isDownloadingUpdate || !this.isSupervisedRuntimeUpdate()) {
      this.emitUpdateError(new Error('A verified update and preserving native supervisor are required to apply updates.')); return false;
    }
    void this.activatePublicUpdate().catch(error => this.emitUpdateError(this.toError(error)));
    return true;
  }

  public async checkForUpdatesOnStartup(): Promise<void> {
    if (!this.autoUpdaterEnabled || this.startupAutoUpdateTriggered) return;
    this.startupAutoUpdateTriggered = true;
    const due = Date.now() + 10000;
    const timer = setTimeout(() => { void this.runUpdateFlow('startup', due).catch(error => this.emitUpdateError(this.toError(error))); }, 10000); timer.unref?.();
  }

  private async runUpdateFlow(trigger: 'startup' | 'interval', scheduledAt: number): Promise<void> {
    const deferred = (outcome: 'busy' | 'not-serving') => { void writePublicUpdatePollEvent(PathManager.getUserDataPath(), {
      package: 'desktop-app', cycleId: crypto.randomUUID(), trigger, scheduledAt, startedAt: Date.now(), completedAt: Date.now(),
      installedVersion: app.getVersion(), installedSourceCommit: getDesktopBuildInfo()?.gitCommit, repository: desktopReleaseRepository(), outcome,
    }); };
    if (this.isDownloadingUpdate || this.currentPromotionPromise) { deferred('busy'); return; }
    if (!await this.isServingUpdaterOwner()) { deferred('not-serving'); return; }
    if (this.currentCheckPromise) deferred('busy');
    await this.checkForUpdatesForTrigger(trigger, scheduledAt);
    const offered = this.availableUpdateInfo?.version;
    const pending = this.managedPublicUpdate?.receipt.version;
    if (offered && (!pending || this.compareVersions(offered, pending) > 0) && this.shouldAllowAutoDownload()) await this.downloadUpdate();
    if (this.updateDownloaded) await this.tryAutomaticInstall();
  }

  public enableAutoUpdater(): void {
    if (!this.autoUpdaterEnabled) return;
    void this.checkForUpdatesOnStartup();
    if (!this.updateCheckTimer) {
      let due = Date.now() + UPDATE_INTERVAL_MS;
      this.updateCheckTimer = setInterval(() => { const scheduledAt = due; due += UPDATE_INTERVAL_MS; void this.runUpdateFlow('interval', scheduledAt).catch(error => this.emitUpdateError(this.toError(error))); }, UPDATE_INTERVAL_MS);
      this.updateCheckTimer.unref?.();
    }
  }

  private async isServingUpdaterOwner(): Promise<boolean> {
    return await this.qualifyPipelineControllerParent() === 'serving';
  }

  private async qualifyPipelineControllerParent(): Promise<'serving'|'retired'|'unknown'> {
    if (!this.isSupervisedRuntimeUpdate()) {
      if (process.env.AGLIT_DEPLOY_GENERATION_ID || process.env.AGLIT_SUPERVISED_GENERATION) return 'unknown';
      try{return this.pipelineControllerStandaloneQualification?.()===true?'serving':'unknown';}catch{return 'unknown';}
    }
    const generationId = process.env.AGLIT_DEPLOY_GENERATION_ID;
    const host = process.env.AGLIT_RUNTIME_SUPERVISOR_HOST || '127.0.0.1';
    const port = Number(process.env.AGLIT_RUNTIME_SUPERVISOR_PORT);
    if (!generationId || !['127.0.0.1', 'localhost', '[::1]', '::1'].includes(host) ||
        !Number.isInteger(port) || port < 1 || port > 65535) return 'unknown';
    try {
      const response = await fetch('http://' + (host === '::1' ? '[::1]' : host) + ':' + port + '/__aglit/deploy/status', {
        headers: getLocalSdkAuthorizationHeaders(), redirect: 'error', signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) return 'unknown';
      const state = (await response.json()) as RuntimeSupervisorStatusResponse, supervisor = state.supervisor;
      const own = supervisor?.generations?.[generationId], serving = supervisor?.activeGenerationId ? supervisor.generations?.[supervisor.activeGenerationId] : undefined;
      if (state.success !== true || own?.pid !== process.pid || !serving || serving.status !== 'ready' ||
          serving.initialSetup || typeof serving.pid !== 'number' || !Number.isSafeInteger(serving.pid) || serving.pid < 1) return 'unknown';
      if (supervisor.activeGenerationId === generationId)
        return own.status === 'ready' && !own.initialSetup ? 'serving' : 'unknown';
      return 'retired';
    } catch { return 'unknown'; }
  }

  private emitUpdateError(error: Error): void {
    this.isChecking = false; this.isDownloadingUpdate = false;
    console.error('[AutoUpdater]', error);
    if (this.listenerCount('error') > 0) this.emit('error', error);
    this.sendToRenderer('update-error', { message: error.message });
  }

  private compareVersions(a: string, b: string): number {
    const aParts = a.split('.').map(part => Number.parseInt(part, 10));
    const bParts = b.split('.').map(part => Number.parseInt(part, 10));
    const maxLen = Math.max(aParts.length, bParts.length);
    for (let i = 0; i < maxLen; i += 1) {
      const diff = (aParts[i] || 0) - (bParts[i] || 0);
      if (diff !== 0) {
        return diff;
      }
    }
    return 0;
  }

  private normalizeVersionForCompare(version: string): string {
    return version.trim().replace(/^v/i, '');
  }

  private isNewerThanCurrentVersion(version: string | null | undefined): boolean {
    if (!version) {
      return false;
    }
    const normalizedCandidate = this.normalizeVersionForCompare(version);
    const normalizedCurrent = this.normalizeVersionForCompare(app.getVersion());
    return this.compareVersions(normalizedCandidate, normalizedCurrent) > 0;
  }

  private getUpdaterInstallTraceLogPath(): string | null {
    if (process.platform !== 'win32') {
      return null;
    }

    try {
      const logDir = path.join(app.getPath('userData'), 'logs');
      fs.mkdirSync(logDir, { recursive: true });
      return path.join(logDir, 'updater-install.log');
    } catch {
      return null;
    }
  }

  private appendUpdaterInstallTrace(message: string, details?: Record<string, unknown>): void {
    const suffix = details && Object.keys(details).length > 0 ? ` ${JSON.stringify(details)}` : '';
    const line = `[${new Date().toISOString()}] ${message}${suffix}`;
    console.log(`🧾 [AutoUpdaterTrace] ${message}${suffix}`);

    const tracePath = this.getUpdaterInstallTraceLogPath();
    if (!tracePath) {
      return;
    }

    try {
      fs.appendFileSync(tracePath, `${line}\n`, 'utf8');
    } catch {
      // Best-effort trace logging only.
    }
  }

  private emitCheckingForUpdate(): void {
    console.log('🔍 Checking for updates...');
    this.isChecking = true;
    this.emit('checking-for-update');
    this.sendToRenderer('update-checking');
  }

  private emitUpdateAvailable(info: UpdateInfo): void {
    console.log('✅ Update available:', info.version);
    this.isChecking = false;
    this.availableVersion = info.version;
    this.updateDownloaded = false;
    this.availableUpdateInfo = info;
    this.availableUpdateSizeBytes = this.extractUpdateSizeBytes(info);
    const isRequired = info.isRequired === true;
    if (isRequired) {
      console.log('🔴 This is a REQUIRED update');
    }
    this.emit('update-available', info);
    this.sendToRenderer('update-available', {
      version: info.version,
      releaseNotes: info.releaseNotes,
      releaseName: info.releaseName,
      releaseDate: info.releaseDate,
      isRequired,
    });
  }

  private emitUpdateNotAvailable(info?: UpdateInfo): void {
    const version = info?.version ?? app.getVersion();
    console.log('✅ App is up to date:', version);
    this.isChecking = false;
    this.availableVersion = null;
    this.updateDownloaded = false;
    this.availableUpdateInfo = null;
    this.availableUpdateSizeBytes = null;
    this.emit('update-not-available', info ?? { version });
    this.sendToRenderer('update-not-available');
  }

  private extractUpdateSizeBytes(info?: UpdateInfo | null): number | null {
    const size = info?.files?.[0]?.size;
    return Number.isSafeInteger(size) && size! > 0 ? size! : null;
  }

  private resolveMaxUpdateDownloadBytes(): number {
    const raw = (process.env.AGLIT_MAX_UPDATE_DOWNLOAD_BYTES || '').trim();
    if (!raw) return DEFAULT_MAX_UPDATE_DOWNLOAD_BYTES;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return DEFAULT_MAX_UPDATE_DOWNLOAD_BYTES;
    }
    return parsed;
  }

  private resolveMaxMacFullUpdateBytes(): number {
    const raw = (process.env.AGLIT_MAX_MAC_FULL_UPDATE_BYTES || '').trim();
    if (!raw) return DEFAULT_MAX_MAC_FULL_UPDATE_BYTES;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return DEFAULT_MAX_MAC_FULL_UPDATE_BYTES;
    }
    return parsed;
  }

  private formatBytes(bytes?: number | null): string {
    if (!bytes || !Number.isFinite(bytes)) return 'unknown size';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let value = bytes;
    let unitIndex = 0;
    while (value >= 1024 && unitIndex < units.length - 1) {
      value /= 1024;
      unitIndex += 1;
    }
    return `${value.toFixed(value >= 10 || unitIndex === 0 ? 0 : 1)} ${units[unitIndex]}`;
  }

  private clearCache(): void {
    const userDataPath = app.getPath('userData');
    const cacheDirs = ['Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache'];

    for (const dir of cacheDirs) {
      const cachePath = path.join(userDataPath, dir);
      try {
        if (fs.existsSync(cachePath)) {
          fs.rmSync(cachePath, { recursive: true, force: true });
          console.log(`🧹 Cleared cache: ${dir}`);
        }
      } catch (error) {
        console.warn(`⚠️ Failed to clear cache ${dir}:`, error);
      }
    }

    // Also clear session storage cache
    try {
      const defaultSession = session.defaultSession;
      defaultSession
        .clearCache()
        .then(() => {
          console.log('🧹 Cleared session cache');
        })
        .catch(err => {
          console.warn('⚠️ Failed to clear session cache:', err);
        });
    } catch (error) {
      console.warn('⚠️ Failed to clear session cache:', error);
    }
  }

  /**
   * Checks if the app version has changed since last run
   * If so, clears the cache to prevent stale asset issues
   */

  public checkAndClearCacheOnVersionChange(): void {
    const userDataPath = app.getPath('userData');
    const versionFilePath = path.join(userDataPath, VERSION_FILE);
    const currentVersion = app.getVersion();

    try {
      let lastVersion: string | null = null;
      if (fs.existsSync(versionFilePath)) {
        lastVersion = fs.readFileSync(versionFilePath, 'utf-8').trim();
      }

      if (lastVersion !== currentVersion) {
        console.log(
          `🔄 Version changed from ${lastVersion || 'unknown'} to ${currentVersion}, clearing cache...`
        );
        this.clearCache();
      }

      // Update the version file
      fs.writeFileSync(versionFilePath, currentVersion, 'utf-8');
    } catch (error) {
      console.warn('⚠️ Failed to check/update version file:', error);
    }
  }

  public async showUpdateDialog(updateInfo: UpdateInfo): Promise<boolean> {
    if (!this.mainWindow) {
      console.warn('⚠️ No main window available for update dialog');
      return false;
    }

    const { response } = await dialog.showMessageBox(this.mainWindow, {
      type: 'info',
      title: 'Update Available',
      message: `Aglit AI ${updateInfo.version} is now available.`,
      detail: updateInfo.releaseNotes
        ? `Release Notes:\n${updateInfo.releaseNotes}`
        : 'A new version is available for download.',
      buttons: ['Download Update', 'View Release Notes', 'Later'],
      defaultId: 0,
      cancelId: 2,
    });

    if (response === 0) {
      // Download update
      await this.downloadUpdate();
      return true;
    } else if (response === 1) {
      await this.openPublicReleases();
      return false;
    }

    return false;
  }

  public async showRestartDialog(): Promise<boolean> {
    if (!this.mainWindow) {
      console.warn('⚠️ No main window available for restart dialog');
      return false;
    }

    const { response } = await dialog.showMessageBox(this.mainWindow, {
      type: 'info',
      title: 'Update Ready',
      message: 'Update downloaded successfully!',
      detail:
        'The update has been downloaded and is ready to install. A replacement runtime will be verified before switching tools. Existing tasks stay on their original runtime until they finish. Apply the update now?',
      buttons: ['Apply Update', 'Later'],
      defaultId: 0,
      cancelId: 1,
    });

    if (response === 0) {
      this.installUpdate();
      return true;
    }

    return false;
  }

  private shouldAllowAutoDownload(): boolean {
    if (!this.availableUpdateSizeBytes) {
      return true;
    }

    if (this.availableUpdateSizeBytes > this.maxUpdateDownloadBytes) {
      console.warn(
        `⚠️ [AutoUpdater] Update size ${this.formatBytes(
          this.availableUpdateSizeBytes
        )} exceeds auto-download limit ${this.formatBytes(this.maxUpdateDownloadBytes)}.`
      );
      return false;
    }

    if (
      process.platform === 'darwin' &&
      this.availableUpdateSizeBytes > this.maxMacFullUpdateBytes
    ) {
      console.warn(
        `⚠️ [AutoUpdater] macOS update ${this.formatBytes(
          this.availableUpdateSizeBytes
        )} exceeds safe in-app limit ${this.formatBytes(this.maxMacFullUpdateBytes)}.`
      );
      return false;
    }

    return true;
  }

  private async showManualDownloadDialog(): Promise<void> {
    try {
      const sizeLabel = this.formatBytes(this.availableUpdateSizeBytes);
      const macLimit =
        process.platform === 'darwin' && this.maxMacFullUpdateBytes < this.maxUpdateDownloadBytes
          ? this.maxMacFullUpdateBytes
          : null;
      const limitLabel = this.formatBytes(macLimit ?? this.maxUpdateDownloadBytes);
      const detail =
        this.availableUpdateSizeBytes && this.availableUpdateSizeBytes > 0
          ? `This update is ${sizeLabel}, which exceeds the in-app auto-download limit (${limitLabel}).\n\nPlease download the update from the verified GitHub release.`
          : 'This update is too large to auto-download. Please download it from the verified GitHub release.';

      if (this.mainWindow && !this.mainWindow.isDestroyed()) {
        const { response } = await dialog.showMessageBox(this.mainWindow, {
          type: 'warning',
          title: 'Manual Update Required',
          message: 'Manual download required for this update.',
          detail,
          buttons: ['Open GitHub Download', 'Cancel'],
          defaultId: 0,
          cancelId: 1,
        });
        if (response === 0) {
          await this.openPublicManualDownload();
        }
      } else {
        console.warn(`⚠️ [AutoUpdater] ${detail}`);
        await this.openPublicManualDownload();
      }
    } catch (error) {
      console.error('❌ Failed to open manual update dialog:', error);
    }
  }

  private sendToRenderer(channel: string, data?: any): void {
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.webContents.send(channel, data);
    }
  }

  public getUpdateStatus(): {
    isChecking: boolean;
    updateDownloaded: boolean;
    isDownloading: boolean;
    version?: string;
  } {
    return {
      isChecking: this.isChecking,
      updateDownloaded: this.updateDownloaded,
      isDownloading: this.isDownloadingUpdate,
      version: (this.updateDownloaded ? this.managedPublicUpdate?.receipt.version : this.availableVersion) ?? undefined,
    };
  }

}
