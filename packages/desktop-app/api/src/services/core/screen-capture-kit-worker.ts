import { type ChildProcessWithoutNullStreams, execFile, spawn } from 'child_process';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'readline';
import { promisify } from 'util';
import sharp from 'sharp';

import { PathManager } from '../../utils/path-manager';
import { verifyScreenControlExecutableAsync } from './screen-control-native';
import {validateSystemAudioStart,validateSystemAudioRead,validateSystemAudioResponse,
  type SystemAudioStartRequest,type SystemAudioReadRequest,type SystemAudioReadResult} from './screen-control-audio-protocol';
export type {SystemAudioStartRequest,SystemAudioReadRequest,SystemAudioReadResult} from './screen-control-audio-protocol';

export const SCREEN_CAPTURE_WINDOW_NOT_FOUND_CODE = 'SCREEN_CAPTURE_WINDOW_NOT_FOUND';
export const SCREEN_CAPTURE_BLANK_FRAME_CODE = 'SCREEN_CAPTURE_BLANK_FRAME';

const HELPER_WINDOW_NOT_FOUND_REGEX = /HelperError\s+error\s+1|missing\s+window/i;
const SCK_DEBUG = process.env.AGLIT_SCK_DEBUG === '1';

const debugLog = (...args: Array<string | number | Record<string, unknown>>): void => {
  if (!SCK_DEBUG) {
    return;
  }
  console.log('[ScreenCaptureKitWorker]', ...args);
};

export type ScreenCaptureKitTarget = 'window' | 'display';

export interface ScreenCaptureKitCaptureRequest {
  target: ScreenCaptureKitTarget;
  windowNumber?: number;
  displayId?: number;
  width?: number;
  height?: number;
  timeoutMs?: number;
  sessionKey?: string;
  keepAlive?: boolean;
}

export type WindowCaptureStatus = 'visible' | 'minimized' | 'off_screen' | null;

export interface ScreenCaptureKitCaptureResult {
  buffer: Buffer;
  width: number;
  height: number;
  format: 'png';
  /** Window visibility status - only present for window captures, null for display captures */
  windowStatus: WindowCaptureStatus;
}

export async function isEffectivelyBlankCapture(input: {
  buffer: Buffer;
  width: number;
  height: number;
}): Promise<boolean> {
  if (input.width <= 0 || input.height <= 0) return false;
  // Detailed pixel analysis is needed only for unusually compressible frames. This keeps the
  // normal live-capture path free of image-decoding overhead.
  if (input.buffer.length > Math.max(16_384, input.width * input.height * 0.02)) return false;
  const stats = await sharp(input.buffer).stats();
  const colorChannels = stats.channels.slice(0, 3);
  return (
    colorChannels.length > 0 &&
    colorChannels.every(channel => channel.mean <= 2 && channel.stdev <= 2)
  );
}

export interface SCKWindowInfo {
  windowNumber: number;
  title: string | null;
  appName: string | null;
  appBundleId: string | null;
  appPid: number | null;
  isOnScreen: boolean;
  zOrderIndex?: number | null;
  bounds: {
    x: number;
    y: number;
    width: number;
    height: number;
  } | null;
}

export interface SCKListWindowsResult {
  windows: SCKWindowInfo[];
  appIcons: Record<string, string>; // bundleId -> base64 PNG data URI
}

type HelperResponse =
  | {
      type: 'ready';
      servicePid?: number;
      systemAudioVersion?: number;
    }
  | {
      type: 'result';
      requestId: string;
      format: 'png';
      width: number;
      height: number;
      data: string;
      windowStatus?: string | null; // "visible", "minimized", "off_screen", or null for display targets
    }
  | {
      type: 'ack';
      requestId: string;
    }
  | {
      type: 'windows';
      requestId: string;
      windows: SCKWindowInfo[];
      appIcons: Record<string, string>;
    }
  | ({type:'audio';requestId:string} & Record<string,unknown>)
  | {
      type: 'error';
      requestId: string;
      error: { message?: string };
    };

export class ScreenCaptureKitWorker {
  private static readonly HELPER_READY_TIMEOUT_MS = 30000;
  private static readonly BLANK_FRAME_RESTART_THRESHOLD = 2;

  private helperPath: string | null = null;
  private child: ChildProcessWithoutNullStreams | null = null;
  private rl: readline.Interface | null = null;
  private stderrRl: readline.Interface | null = null;
  private pendingRequests = new Map<
    string,
    | {kind:'audio';resolve:(value:unknown)=>void;reject:(reason?:unknown)=>void;timer:NodeJS.Timeout;startMs:number}
    | {
        kind: 'capture';
        resolve: (value: ScreenCaptureKitCaptureResult) => void;
        reject: (reason?: unknown) => void;
        timer: NodeJS.Timeout;
        startMs: number;
      }
    | {
        kind: 'command';
        resolve: () => void;
        reject: (reason?: unknown) => void;
        timer: NodeJS.Timeout;
        startMs: number;
      }
    | {
        kind: 'list_windows';
        resolve: (value: SCKListWindowsResult) => void;
        reject: (reason?: unknown) => void;
        timer: NodeJS.Timeout;
        startMs: number;
      }
  >();
  private startPromise: Promise<void> | null = null;
  private helperStartMs: number | null = null;
  private helperReadyLogged = false;
  private helperReady = false;
  private helperServicePid: number | null = null;
  private isDisposing = false;
  private captureQueue: Promise<void> = Promise.resolve();
  private restartPromise: Promise<void> | null = null;
  private consecutiveBlankFrames = 0;
  private systemAudioVersion = 0;
  private systemAudioSession: (SystemAudioStartRequest & {lastSequence:number;lastTimestampUs:number;lastDroppedFrames:number}) | null = null;
  private systemAudioReadPending = false;
  private systemAudioEpoch = 0;
  private systemAudioLifecycle: Promise<void> = Promise.resolve();

  private audioLifecycle<T>(operation:()=>Promise<T>):Promise<T> {
    const next=this.systemAudioLifecycle.then(operation,operation);
    this.systemAudioLifecycle=next.then(()=>{},()=>{});
    return next;
  }

  async startSystemAudio(request:SystemAudioStartRequest):Promise<void> {
    validateSystemAudioStart(request);
    request={sessionKey:request.sessionKey,displayId:request.displayId};
    const epoch=this.systemAudioEpoch;
    return this.audioLifecycle(async()=>{
      if(epoch!==this.systemAudioEpoch)throw Error('System audio start was revoked.');
      await this.ensureProcess();
      if(epoch!==this.systemAudioEpoch)throw Error('System audio start was revoked.');
      if(this.systemAudioVersion!==1)throw Error('System audio is unavailable in this Screen Control build.');
      if(this.systemAudioSession) {
        if(this.systemAudioSession.sessionKey===request.sessionKey && this.systemAudioSession.displayId===request.displayId)return;
        throw Error('Stop the owned system audio session before changing its target.');
      }
      try {await this.audioCommand({type:'audio_start',...request,target:'display'},25000);}
      catch(error) {await this.dispose();throw error;}
      if(epoch!==this.systemAudioEpoch)throw Error('System audio start was revoked.');
      this.systemAudioSession={...request,lastSequence:0,lastTimestampUs:0,lastDroppedFrames:0};
    });
  }

  async readSystemAudio(request:SystemAudioReadRequest):Promise<SystemAudioReadResult> {
    const limits=validateSystemAudioRead(request);
    const session=this.systemAudioSession,epoch=this.systemAudioEpoch;
    if(!session || session.sessionKey!==request.sessionKey)throw Error('Owned system audio session required.');
    if(this.systemAudioReadPending)throw Error('Only one system audio pull may be pending.');
    this.systemAudioReadPending=true;
    try {
      const raw=await this.audioCommand({type:'audio_read',sessionKey:request.sessionKey,...limits},limits.timeoutMs+1500,true);
      if(epoch!==this.systemAudioEpoch || this.systemAudioSession!==session)throw Error('System audio read was revoked.');
      const result=validateSystemAudioResponse(raw,{...session,maxFrames:limits.maxFrames});
      session.lastSequence=result.sequence;session.lastTimestampUs=result.timestampUs;session.lastDroppedFrames=result.droppedFrames;
      return result;
    } catch(error) {
      if(this.systemAudioSession===session)await this.stopSystemAudio(session.sessionKey).catch(()=>{});
      throw error;
    } finally {this.systemAudioReadPending=false;}
  }

  async stopSystemAudio(sessionKey:string):Promise<void> {
    return this.audioLifecycle(async()=>{
      const session=this.systemAudioSession;
      if(!session)return;
      if(session.sessionKey!==sessionKey)throw Error('System audio session owner differs.');
      this.systemAudioSession=null;
      try {await this.audioCommand({type:'audio_stop',sessionKey},1500);}
      catch(error) {await this.dispose();throw error;}
    });
  }

  private audioCommand(command:Record<string,unknown>,timeoutMs:number,data=false):Promise<unknown> {
    const child=this.child,requestId=randomUUID();
    if(!child || child.killed || !this.helperReady)return Promise.reject(Error('Screen Control audio connection unavailable.'));
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>this.rejectPendingRequest(requestId,Error('Screen Control audio command timed out.')),timeoutMs);
      timer.unref?.();
      const common={reject,timer,startMs:Date.now()};
      if(data)this.pendingRequests.set(requestId,{kind:'audio',resolve,...common});
      else this.pendingRequests.set(requestId,{kind:'command',resolve:()=>resolve(undefined),...common});
      this.writeHelperPayload(child,requestId,JSON.stringify({...command,requestId}));
    });
  }

  private resolveHelperPath(): string {
    if (this.helperPath && fs.existsSync(this.helperPath)) {
      return this.helperPath;
    }

    const candidates = PathManager.getScreenCaptureHelperCandidates();
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        this.helperPath = candidate;
        debugLog('Resolved helper path', this.helperPath);
        return candidate;
      }
    }

    throw new Error(
      [
        'Screen capture helper not found.',
        ...candidates.map(candidate => `- ${candidate}`),
        'Build the helper via `swift build` in packages/desktop-app/native/screen-capture-helper or reinstall the desktop app.',
      ].join('\n')
    );
  }

  async warm(): Promise<void> {
    await this.ensureProcess();
    // The Swift helper now does synchronous warmup (SCShareableContent.current) before
    // accepting commands, so we just need to verify the helper is responsive.
    // Use a longer timeout (30s) since the helper may still be completing warmup.
    try {
      await this.listWindowsWithTimeout({ includeOffScreen: false, timeoutMs: 30000 });
    } catch (error) {
      // Ignore errors during warm-up, the helper will retry on next request
      console.warn('[ScreenCaptureKitWorker] Failed to verify helper is ready during warm:', error);
    }
  }

  async verifyReady(timeoutMs = 30000): Promise<void> {
    await this.ensureProcess();
    await this.listWindowsWithTimeout({ includeOffScreen: false, timeoutMs, fresh: true });
  }

  private async listWindowsWithTimeout(options: {
    includeOffScreen?: boolean;
    timeoutMs: number;
    fresh?: boolean;
  }): Promise<SCKListWindowsResult> {
    if (process.platform !== 'darwin') {
      throw new Error('ScreenCaptureKit is only available on macOS');
    }

    await this.ensureProcess();

    const requestId = randomUUID();
    const payload = JSON.stringify({
      type: 'list_windows',
      requestId,
      includeOffScreen: options.includeOffScreen ?? false,
      fresh: options.fresh ?? false,
    });

    return new Promise<SCKListWindowsResult>((resolve, reject) => {
      const child = this.child;
      if (!child || !child.stdin || child.killed) {
        reject(new Error('Screen capture helper unavailable'));
        return;
      }

      const startMs = Date.now();
      const timer = setTimeout(() => {
        this.rejectPendingRequest(requestId, this.buildTimeoutError('list windows'));
        void this.scheduleRestartAfterTimeout();
      }, options.timeoutMs);
      timer.unref?.();

      this.pendingRequests.set(requestId, {
        kind: 'list_windows',
        resolve,
        reject,
        timer,
        startMs,
      });

      this.writeHelperPayload(child, requestId, payload);
    });
  }

  async capture(request: ScreenCaptureKitCaptureRequest): Promise<ScreenCaptureKitCaptureResult> {
    const runCapture = async (): Promise<ScreenCaptureKitCaptureResult> => {
      if (process.platform !== 'darwin') {
        throw new Error('ScreenCaptureKit is only available on macOS');
      }

      await this.ensureProcess();
      debugLog('Capture request', {
        target: request.target,
        windowNumber: request.windowNumber,
        displayId: request.displayId,
        width: request.width,
        height: request.height,
      });

      const requestId = randomUUID();
      const payload = JSON.stringify({
        type: 'capture',
        requestId,
        target: request.target,
        windowNumber: request.windowNumber,
        displayId: request.displayId,
        width: request.width,
        height: request.height,
        timeoutMs: request.timeoutMs,
        sessionKey: request.sessionKey,
        keepAlive: request.keepAlive ?? false,
      });

      return new Promise<ScreenCaptureKitCaptureResult>((resolve, reject) => {
        const child = this.child;
        if (!child || !child.stdin || child.killed) {
          reject(new Error('Screen capture helper unavailable'));
          return;
        }

        const startMs = Date.now();
        // ScreenCaptureKit content discovery can legitimately take 15-20s on a busy
        // managed VM (especially after tccd reload or the first cold capture). The
        // previous 10s ceiling killed a healthy helper mid-capture and made both
        // local QA and live-stream startup fail deterministically under load.
        const requestedTimeoutMs = request.timeoutMs ?? 15_000;
        const timeoutMs = Math.max(25_000, Math.min(65_000, requestedTimeoutMs + 5_000));
        const timer = setTimeout(() => {
          console.warn(
            '[ScreenCaptureKitWorker] Capture timed out',
            JSON.stringify({
              requestId,
              target: request.target,
              windowNumber: request.windowNumber,
              displayId: request.displayId,
              timeoutMs,
              pendingRequests: this.pendingRequests.size,
              helperPid: this.child?.pid ?? null,
            })
          );
          this.rejectPendingRequest(requestId, this.buildTimeoutError('capture'));
          void this.scheduleRestartAfterTimeout();
        }, timeoutMs);
        timer.unref?.();

        this.pendingRequests.set(requestId, { kind: 'capture', resolve, reject, timer, startMs });

        this.writeHelperPayload(child, requestId, payload);
      });
    };

    const next = this.captureQueue.then(runCapture, runCapture);
    const requestedTimeoutMs = request.timeoutMs ?? 15_000;
    // Requests share one helper process. Background thumbnail refreshes can already
    // be ahead of an interactive/live request, so its queue allowance must cover
    // at least one cold ScreenCaptureKit discovery plus capture cycle.
    const queueTimeoutMs = Math.max(45_000, Math.min(75_000, requestedTimeoutMs + 30_000));
    const guarded = new Promise<ScreenCaptureKitCaptureResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        console.warn(
          '[ScreenCaptureKitWorker] Queued capture timed out',
          JSON.stringify({
            target: request.target,
            windowNumber: request.windowNumber,
            displayId: request.displayId,
            queueTimeoutMs,
            pendingRequests: this.pendingRequests.size,
            helperPid: this.child?.pid ?? null,
          })
        );
        this.captureQueue = Promise.resolve();
        void this.scheduleRestartAfterTimeout();
        reject(this.buildTimeoutError('queued capture'));
      }, queueTimeoutMs);
      timer.unref?.();
      next.then(
        result => {
          clearTimeout(timer);
          resolve(result);
        },
        error => {
          clearTimeout(timer);
          reject(error);
        }
      );
    });
    this.captureQueue = guarded.then(
      () => undefined,
      () => undefined
    );
    return guarded;
  }

  async release(sessionKey: string): Promise<void> {
    if (!sessionKey) {
      return;
    }
    if(this.systemAudioSession?.sessionKey===sessionKey)await this.stopSystemAudio(sessionKey);
    await this.ensureProcess();

    const requestId = randomUUID();
    const payload = JSON.stringify({
      type: 'release',
      requestId,
      sessionKey,
    });

    await new Promise<void>((resolve, reject) => {
      const child = this.child;
      if (!child || !child.stdin || child.killed) {
        reject(new Error('Screen capture helper unavailable'));
        return;
      }

      const startMs = Date.now();
      const timer = setTimeout(() => {
        console.warn(
          '[ScreenCaptureKitWorker] Release timed out',
          JSON.stringify({ sessionKey, requestId, pendingRequests: this.pendingRequests.size })
        );
        this.rejectPendingRequest(
          requestId,
          new Error('Screen capture helper timed out before responding')
        );
      }, 5000);
      timer.unref?.();

      this.pendingRequests.set(requestId, { kind: 'command', resolve, reject, timer, startMs });

      this.writeHelperPayload(child, requestId, payload);
    });
  }

  async listWindows(options?: {
    includeOffScreen?: boolean;
    fresh?: boolean;
  }): Promise<SCKListWindowsResult> {
    if (process.platform !== 'darwin') {
      throw new Error('ScreenCaptureKit is only available on macOS');
    }

    const ensureStart = Date.now();
    await this.ensureProcess();
    const ensureTime = Date.now() - ensureStart;
    if (ensureTime > 50) {
      console.log(`⏱️ [SCKWorker] ensureProcess took ${ensureTime}ms`);
    }
    debugLog('List windows request', { includeOffScreen: options?.includeOffScreen ?? false });

    const requestId = randomUUID();
    const payload = JSON.stringify({
      type: 'list_windows',
      requestId,
      includeOffScreen: options?.includeOffScreen ?? false,
      fresh: options?.fresh ?? true,
    });

    return new Promise<SCKListWindowsResult>((resolve, reject) => {
      const child = this.child;
      if (!child || !child.stdin || child.killed) {
        reject(new Error('Screen capture helper unavailable'));
        return;
      }

      const startMs = Date.now();
      const timer = setTimeout(() => {
        this.rejectPendingRequest(requestId, this.buildTimeoutError('list windows'));
        void this.scheduleRestartAfterTimeout();
      }, 10000);
      timer.unref?.();

      this.pendingRequests.set(requestId, {
        kind: 'list_windows',
        resolve,
        reject,
        timer,
        startMs,
      });

      this.writeHelperPayload(child, requestId, payload);
    });
  }

  async dispose(): Promise<void> {
    this.systemAudioEpoch++;
    this.systemAudioSession=null;
    this.systemAudioVersion=0;
    this.isDisposing = true;
    this.startPromise = null;
    this.helperReady = false;
    if (this.rl) {
      this.rl.removeAllListeners();
      this.rl.close();
      this.rl = null;
    }
    if (this.stderrRl) {
      this.stderrRl.removeAllListeners();
      this.stderrRl.close();
      this.stderrRl = null;
    }
    this.rejectAllPending(new Error('Screen capture helper disposed'));

    const child = this.child;
    this.child = null;
    if (!child) {
      this.isDisposing = false;
      return;
    }

    await new Promise<void>(resolve => {
      let settled = false;
      let forceKillTimer: NodeJS.Timeout | null = null;
      let abandonTimer: NodeJS.Timeout | null = null;
      const cleanup = () => {
        if (settled) {
          return;
        }
        settled = true;
        if (forceKillTimer) {
          clearTimeout(forceKillTimer);
        }
        if (abandonTimer) {
          clearTimeout(abandonTimer);
        }
        child.removeAllListeners();
        resolve();
      };
      child.once('exit', cleanup);
      try {
        child.kill('SIGTERM');
        forceKillTimer = setTimeout(() => {
          // `child.killed` only means Node delivered a signal; it does not mean the
          // process exited. Check the actual exit state so a helper which ignores
          // SIGTERM cannot survive every restart and accumulate across HMR cycles.
          if (!settled && child.exitCode == null) {
            try {
              child.kill('SIGKILL');
            } catch {
              // ignore
            }
          }
          abandonTimer = setTimeout(cleanup, 500);
          abandonTimer.unref?.();
        }, 1500);
        forceKillTimer.unref?.();
      } catch {
        cleanup();
      }
    });
    this.isDisposing = false;
  }

  get servicePid(): number | null {
    return this.helperReady ? this.helperServicePid : null;
  }

  async restart(): Promise<void> {
    await this.killOrphanHelpers();
    await this.dispose();
  }

  private async ensureProcess(): Promise<void> {
    if (this.child && !this.child.killed && this.helperReady) {
      return;
    }
    if (this.isDisposing) {
      return;
    }
    if (this.startPromise) {
      return this.startPromise;
    }

    const isCurrentStart = (): boolean => this.startPromise === start;
    const start: Promise<void> = (async () => {
      await this.killOrphanHelpers();
      const startMs = Date.now();
      const helperPath = await verifyScreenControlExecutableAsync(this.resolveHelperPath());
      if (!isCurrentStart() || this.isDisposing) {
        throw new Error('Screen capture helper start cancelled');
      }
      await new Promise<void>((resolve, reject) => {
        try {
          const resolveElapsed = Date.now() - startMs;
          if (resolveElapsed > 50) {
            console.warn(`⏱️ [ScreenCaptureKitWorker] resolveHelperPath took ${resolveElapsed}ms`);
          }
          const isDev = PathManager.isDevMode();
          const logDir = PathManager.getHelperLogDirectory();
          try {
            fs.mkdirSync(logDir, { recursive: true });
          } catch {
            // Ignore log directory failures; stderr still flows to node.
          }
          const helperVerbose = process.env.AGLIT_SCK_HELPER_VERBOSE ?? (isDev ? '1' : '');
          const spawnStartMs = Date.now();
          debugLog('Spawning helper', helperPath);
          const helperArgs = ['--capture-connect', 'capture'];
          const child = spawn(helperPath, helperArgs, {
            stdio: ['pipe', 'pipe', 'pipe'],
            env: {
              ...process.env,
              AGLIT_SUPPRESS_STDIO_LOGS: '1',
              AGLIT_SCK_LOG_PATH: path.join(logDir, 'screen-capture-helper.log'),
              AGLIT_SCK_HELPER_VERBOSE: helperVerbose,
            },
          });

          this.child = child;
          this.helperStartMs = spawnStartMs;
          this.helperReadyLogged = false;
          this.helperReady = false;
          this.helperServicePid = null;
          debugLog('Helper spawned', { pid: child.pid });
          if (child.stdin?.setDefaultEncoding) {
            child.stdin.setDefaultEncoding('utf8');
          }
          child.stdin.on('error', error => {
            console.warn('[ScreenCaptureKitWorker] helper stdin error:', error);
            this.handleProcessExit(error instanceof Error ? error : new Error(String(error)));
          });

          const rl = readline.createInterface({ input: child.stdout });
          this.rl = rl;
          rl.on('line', line => {
            if (SCK_DEBUG && line) {
              debugLog('Helper stdout', line.slice(0, 400));
            }
            void this.handleHelperLine(line);
          });

          const stderrRl = readline.createInterface({ input: child.stderr });
          this.stderrRl = stderrRl;
          stderrRl.on('line', line => {
            const text = line?.trim();
            if (!text) {
              return;
            }
            if (
              text.includes('Warmup completed') ||
              text.includes('Received capture request') ||
              text.includes('Received list_windows request')
            ) {
              this.markHelperReady(text);
            }
            console.warn('[ScreenCaptureKitWorker] helper stderr:', text);
          });

          child.once('error', error => {
            if (this.startPromise) {
              reject(error);
            } else {
              this.handleProcessExit(error);
            }
          });

          child.once('exit', (code, signal) => {
            console.warn(
              '[ScreenCaptureKitWorker] helper exited',
              JSON.stringify({ pid: child.pid, code, signal })
            );
            this.handleProcessExit();
          });

          child.once('spawn', () => {
            const elapsedMs = Date.now() - spawnStartMs;
            console.log(
              `⏱️ [ScreenCaptureKitWorker] Helper spawned in ${elapsedMs}ms (pid=${child.pid})`
            );
            const readyTimer = setTimeout(() => {
              reject(
                new Error(
                  `Screen capture helper failed to become ready within ${ScreenCaptureKitWorker.HELPER_READY_TIMEOUT_MS}ms`
                )
              );
              void this.scheduleRestartAfterTimeout();
            }, ScreenCaptureKitWorker.HELPER_READY_TIMEOUT_MS);
            readyTimer.unref?.();

            const waitUntilReady = async (): Promise<void> => {
              try {
                while (true) {
                  if (this.child !== child || child.killed) {
                    throw new Error('Screen capture helper exited before becoming ready');
                  }
                  if (this.helperReady) {
                    clearTimeout(readyTimer);
                    resolve();
                    return;
                  }
                  await new Promise<void>(resume => setTimeout(resume, 50));
                }
              } catch (error) {
                clearTimeout(readyTimer);
                reject(error instanceof Error ? error : new Error(String(error)));
              }
            };

            void waitUntilReady();
          });
        } catch (error) {
          reject(error);
        }
      });
    })().finally(() => {
      if (isCurrentStart()) this.startPromise = null;
    });
    this.startPromise = start;
    return start;
  }

  private async handleHelperLine(line: string): Promise<void> {
    let parsed: HelperResponse | null = null;
    try {
      parsed = JSON.parse(line) as HelperResponse;
    } catch (error) {
      console.warn('[ScreenCaptureKitWorker] Failed to parse helper output:', error);
      if (SCK_DEBUG) {
        debugLog('Unparsed helper output', line.slice(0, 400));
      }
      return;
    }

    if (parsed.type === 'ready') {
      this.systemAudioVersion=parsed.systemAudioVersion===1?1:0;
      this.helperServicePid = parsed.servicePid ?? null;
      if (parsed.servicePid) {
        debugLog('Connected to Swift screen capture service', { pid: parsed.servicePid });
      }
      this.markHelperReady('ready');
      return;
    }

    if (!this.helperReadyLogged && this.helperStartMs) {
      const elapsedMs = Date.now() - this.helperStartMs;
      console.log(
        `⏱️ [ScreenCaptureKitWorker] Helper first response in ${elapsedMs}ms (type=${parsed.type})`
      );
      this.helperReadyLogged = true;
    }

    if (!parsed?.requestId) {
      return;
    }

    const pending = this.pendingRequests.get(parsed.requestId);
    if (!pending) {
      return;
    }
    this.pendingRequests.delete(parsed.requestId);
    clearTimeout(pending.timer);
    const elapsedMs = Date.now() - pending.startMs;
    if (elapsedMs > 500) {
      console.warn(
        '[ScreenCaptureKitWorker] Request slow',
        JSON.stringify({
          requestId: parsed.requestId,
          kind: pending.kind,
          elapsedMs,
        })
      );
    }

    if (parsed.type === 'error') {
      const error = this.normalizeHelperError(parsed.error?.message);
      console.warn(
        '[ScreenCaptureKitWorker] Helper request failed',
        JSON.stringify({
          requestId: parsed.requestId,
          kind: pending.kind,
          message: error.message,
          helperPath: this.helperPath,
          helperPid: this.child?.pid ?? null,
        })
      );
      pending.reject(error);
      return;
    }

    if (parsed.type === 'ack') {
      if (pending.kind === 'command') {
        pending.resolve();
        return;
      }
      pending.reject(new Error('Received unexpected ack for capture request'));
      return;
    }

    if(parsed.type==='audio') {
      if(pending.kind==='audio'){pending.resolve(parsed);return;}
      pending.reject(Error('Unexpected system audio packet.'));return;
    }

    if (parsed.type === 'windows') {
      if (pending.kind !== 'list_windows') {
        pending.reject(new Error('Received windows result for non-list_windows request'));
        return;
      }
      pending.resolve({ windows: parsed.windows, appIcons: parsed.appIcons });
      return;
    }

    if (pending.kind !== 'capture') {
      pending.reject(new Error('Received capture result for non-capture request'));
      return;
    }

    try {
      const buffer = Buffer.from(parsed.data, 'base64');
      const blankFrame = await isEffectivelyBlankCapture({
        buffer,
        width: parsed.width,
        height: parsed.height,
      }).catch(() => false);
      if (blankFrame) {
        this.consecutiveBlankFrames += 1;
        if (this.consecutiveBlankFrames >= ScreenCaptureKitWorker.BLANK_FRAME_RESTART_THRESHOLD) {
          const error = new Error(
            'Screen capture helper returned repeated visually blank frames; restarting capture.'
          ) as Error & { code?: string };
          error.code = SCREEN_CAPTURE_BLANK_FRAME_CODE;
          pending.reject(error);
          void this.scheduleRestartAfterTimeout();
          return;
        }
      } else {
        this.consecutiveBlankFrames = 0;
      }
      // Normalize windowStatus to our typed enum
      let windowStatus: WindowCaptureStatus = null;
      if (
        parsed.windowStatus === 'visible' ||
        parsed.windowStatus === 'minimized' ||
        parsed.windowStatus === 'off_screen'
      ) {
        windowStatus = parsed.windowStatus;
      }
      pending.resolve({
        buffer,
        width: parsed.width,
        height: parsed.height,
        format: parsed.format,
        windowStatus,
      });
    } catch (error) {
      pending.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private rejectPendingRequest(requestId: string, error: Error): void {
    const pending = this.pendingRequests.get(requestId);
    if (!pending) {
      return;
    }
    this.pendingRequests.delete(requestId);
    clearTimeout(pending.timer);
    pending.reject(error);
  }

  private writeHelperPayload(
    child: ChildProcessWithoutNullStreams,
    requestId: string,
    payload: string
  ): void {
    const handleWriteError = (error: unknown): void => {
      const normalizedError = error instanceof Error ? error : new Error(String(error));
      this.rejectPendingRequest(requestId, normalizedError);
      if (this.isHelperPipeError(normalizedError)) {
        void this.scheduleRestartAfterTimeout();
      }
    };

    try {
      child.stdin.write(`${payload}\n`, error => {
        if (error) {
          handleWriteError(error);
        }
      });
    } catch (error) {
      handleWriteError(error);
    }
  }

  private isHelperPipeError(error: Error): boolean {
    const code = (error as NodeJS.ErrnoException).code;
    return (
      code === 'EPIPE' ||
      code === 'ERR_STREAM_DESTROYED' ||
      /EPIPE|write after end|stream destroyed|closed/i.test(error.message)
    );
  }

  private rejectAllPending(error: Error): void {
    for (const pending of this.pendingRequests.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pendingRequests.clear();
  }

  private normalizeHelperError(message?: string | null): Error {
    const rawMessage =
      typeof message === 'string' && message.trim().length > 0
        ? message.trim()
        : 'Screen capture helper reported an error';
    const error = new Error(rawMessage) as Error & { code?: string };
    if (HELPER_WINDOW_NOT_FOUND_REGEX.test(rawMessage)) {
      error.message = 'Screen capture target window was not found (window closed or replaced).';
      error.code = SCREEN_CAPTURE_WINDOW_NOT_FOUND_CODE;
    }
    return error;
  }

  private buildTimeoutError(context: string): Error {
    return new Error(
      `Screen capture helper timed out before responding (${context}). ` +
        'Check macOS Screen Recording permission for "Aglit AI" in System Settings > Privacy & Security > Screen Recording, then restart the app.'
    );
  }

  private async killOrphanHelpers(): Promise<void> {
    if (process.platform !== 'darwin') {
      return;
    }
    const execFileAsync = promisify(execFile);
    try {
      const helperPath = this.resolveHelperPath();
      const { stdout } = await execFileAsync('/bin/ps', ['-ax', '-o', 'pid=,ppid=,command=']);
      const lines = (stdout || '')
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean);
      let killedCount = 0;
      for (const line of lines) {
        const match = line.match(/^(\d+)\s+(\d+)\s+(.+)$/);
        if (!match) {
          continue;
        }
        const [, pidRaw, ppidRaw, command] = match;
        const pid = Number(pidRaw);
        const ppid = Number(ppidRaw);
        if (!Number.isFinite(pid) || pid <= 0) {
          continue;
        }
        if (this.child?.pid && pid === this.child.pid) {
          continue;
        }
        if (Number.isFinite(ppid) && ppid === process.pid) {
          continue;
        }
        // A process owns one ScreenCaptureKit worker. Helpers from another runtime generation
        // have a different parent and must remain untouched, while same-parent helpers left by
        // HMR/restarts are stale and otherwise accumulate indefinitely.
        if (!Number.isFinite(ppid) || (ppid !== process.pid && ppid !== 1)) {
          continue;
        }

        if (
          !command.includes(' --capture-service ') &&
          (command.includes(helperPath) || command.includes('screen-capture-helper'))
        ) {
          try {
            process.kill(pid, 'SIGTERM');
            killedCount += 1;
          } catch {
            // Ignore failures; process may already be gone.
          }
        }
      }
      if (killedCount > 0) {
        debugLog('Killed orphan helpers', { count: killedCount });
      }
    } catch {
      // Best-effort cleanup only.
    }
  }

  private async scheduleRestartAfterTimeout(): Promise<void> {
    if (!this.child || this.isDisposing) {
      return;
    }
    if (this.restartPromise) {
      return this.restartPromise;
    }
    this.restartPromise = (async () => {
      try {
        debugLog('Restarting helper after timeout');
        await this.killOrphanHelpers();
        await this.dispose();
      } catch {
        // Ignore dispose failures; next capture will try to respawn.
      } finally {
        this.restartPromise = null;
      }
    })();
    return this.restartPromise;
  }

  private handleProcessExit(processError?: Error): void {
    this.systemAudioEpoch++;
    this.systemAudioSession=null;
    this.systemAudioVersion=0;
    if (this.rl) {
      this.rl.removeAllListeners();
      this.rl.close();
      this.rl = null;
    }
    if (this.stderrRl) {
      this.stderrRl.removeAllListeners();
      this.stderrRl.close();
      this.stderrRl = null;
    }

    this.startPromise = null;
    this.helperReady = false;
    const error =
      processError ??
      new Error('Screen capture helper exited unexpectedly. Restarting helper on next capture.');
    this.rejectAllPending(error);

    if (this.child) {
      this.child.removeAllListeners();
      this.child = null;
    }
    debugLog('Helper process exited', processError ? processError.message : 'unknown');
  }

  private markHelperReady(source: string): void {
    if (this.helperReady) {
      return;
    }
    this.helperReady = true;
    debugLog('Helper ready', source);
  }
}
