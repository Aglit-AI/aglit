import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
/**
 * Motion Recording Service
 *
 * Handles saving, loading, and managing motion capture recordings.
 * Recordings contain timestamped frames of face blendshapes, body pose,
 * and hand positions captured via MediaPipe Holistic + Kalidokit.
 */

import * as fs from 'fs';
import * as path from 'path';
import { injectable } from 'tsyringe';
import { PathManager } from '../../../utils/path-manager';

/**
 * A single frame of motion capture data
 */
export interface MotionFrame {
  /** Timestamp in milliseconds from recording start */
  t: number;
  /** Face blendshapes (52 ARKit-compatible values, 0-1) */
  face?: Record<string, number>;
  /** Body pose bone rotations (quaternions as [x,y,z,w]) */
  pose?: Record<string, [number, number, number, number]>;
  /** Left hand bone rotations */
  leftHand?: Record<string, [number, number, number, number]>;
  /** Right hand bone rotations */
  rightHand?: Record<string, [number, number, number, number]>;
}

/**
 * Motion recording metadata and data
 */
export interface MotionRecording {
  /** Schema version */
  version: number;
  /** Recording unique identifier */
  id: string;
  /** Human-readable name */
  name: string;
  /** Target frames per second */
  fps: number;
  /** Total duration in seconds */
  duration: number;
  /** Total number of frames */
  frameCount: number;
  /** ISO timestamp of when recording was created */
  createdAt: string;
  /** Agent ID that owns this recording */
  employeeId: string;
  /** What was tracked */
  tracks: {
    face: boolean;
    pose: boolean;
    hands: boolean;
  };
  /** Recorded frames */
  frames: MotionFrame[];
}

/**
 * Recording metadata (without frames, for listing)
 */
export interface MotionRecordingMeta {
  id: string;
  name: string;
  fps: number;
  duration: number;
  frameCount: number;
  createdAt: string;
  tracks: {
    face: boolean;
    pose: boolean;
    hands: boolean;
  };
}

/**
 * Active recording session
 */
interface ActiveRecording {
  id: string;
  name: string;
  employeeId: string;
  startTime: number;
  fps: number;
  frames: MotionFrame[];
  tracks: {
    face: boolean;
    pose: boolean;
    hands: boolean;
  };
}

const CURRENT_VERSION = 1;
const RECORDINGS_DIR = 'motion-recordings';

@injectable()
export class MotionRecordingService {
  private activeRecordings = new Map<string, ActiveRecording>();

  /**
   * Get the recordings directory for an agent
   */
  private getRecordingsPath(employeeId: string): string {
    return employeeStoragePath(PathManager.getUserDataPath(), employeeId, RECORDINGS_DIR);
  }

  /**
   * Get the file path for a specific recording
   */
  private getRecordingFilePath(employeeId: string, recordingId: string): string {
    return path.join(this.getRecordingsPath(employeeId), `${recordingId}.json`);
  }

  /**
   * Ensure the recordings directory exists
   */
  private ensureRecordingsDir(employeeId: string): void {
    const dir = this.getRecordingsPath(employeeId);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  /**
   * Start a new recording session
   */
  startRecording(params: {
    employeeId: string;
    recordingId?: string;
    name?: string;
    fps?: number;
    trackFace?: boolean;
    trackPose?: boolean;
    trackHands?: boolean;
  }): { id: string; name: string } {
    const {
      employeeId,
      recordingId = `rec_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      name = new Date().toISOString(),
      fps = 30,
      trackFace = true,
      trackPose = true,
      trackHands = true,
    } = params;

    // Check if already recording with this ID
    if (this.activeRecordings.has(recordingId)) {
      throw new Error(`Recording ${recordingId} is already active`);
    }

    const recording: ActiveRecording = {
      id: recordingId,
      name,
      employeeId,
      startTime: Date.now(),
      fps,
      frames: [],
      tracks: {
        face: trackFace,
        pose: trackPose,
        hands: trackHands,
      },
    };

    this.activeRecordings.set(recordingId, recording);
    console.log(`🎬 [MotionRecording] Started recording: ${recordingId} (${name})`);

    return { id: recordingId, name };
  }

  /**
   * Add a frame to an active recording
   */
  addFrame(recordingId: string, frame: MotionFrame): boolean {
    const recording = this.activeRecordings.get(recordingId);
    if (!recording) {
      console.warn(`[MotionRecording] No active recording: ${recordingId}`);
      return false;
    }

    // Adjust timestamp relative to recording start
    const adjustedFrame: MotionFrame = {
      ...frame,
      t: Date.now() - recording.startTime,
    };

    // Filter out untracked data
    if (!recording.tracks.face) delete adjustedFrame.face;
    if (!recording.tracks.pose) delete adjustedFrame.pose;
    if (!recording.tracks.hands) {
      delete adjustedFrame.leftHand;
      delete adjustedFrame.rightHand;
    }

    recording.frames.push(adjustedFrame);
    return true;
  }

  /**
   * Stop recording and save to disk
   */
  async stopRecording(recordingId: string): Promise<MotionRecordingMeta | null> {
    const recording = this.activeRecordings.get(recordingId);
    if (!recording) {
      console.warn(`[MotionRecording] No active recording to stop: ${recordingId}`);
      return null;
    }

    this.activeRecordings.delete(recordingId);

    const duration = (Date.now() - recording.startTime) / 1000;
    const frameCount = recording.frames.length;

    if (frameCount === 0) {
      console.warn(`[MotionRecording] Recording ${recordingId} has no frames, not saving`);
      return null;
    }

    const fullRecording: MotionRecording = {
      version: CURRENT_VERSION,
      id: recording.id,
      name: recording.name,
      fps: recording.fps,
      duration,
      frameCount,
      createdAt: new Date(recording.startTime).toISOString(),
      employeeId: recording.employeeId,
      tracks: recording.tracks,
      frames: recording.frames,
    };

    // Save to disk
    this.ensureRecordingsDir(recording.employeeId);
    const filePath = this.getRecordingFilePath(recording.employeeId, recording.id);
    await fs.promises.writeFile(filePath, JSON.stringify(fullRecording), 'utf-8');

    console.log(
      `🎬 [MotionRecording] Saved recording: ${recordingId} (${frameCount} frames, ${duration.toFixed(1)}s)`
    );

    return {
      id: fullRecording.id,
      name: fullRecording.name,
      fps: fullRecording.fps,
      duration: fullRecording.duration,
      frameCount: fullRecording.frameCount,
      createdAt: fullRecording.createdAt,
      tracks: fullRecording.tracks,
    };
  }

  /**
   * Save a complete recording payload to disk (import path).
   *
   * This is used for importing externally-generated motion (e.g. offline pipelines)
   * where frame timestamps are already relative to recording start.
   */
  async saveRecording(params: {
    employeeId: string;
    recordingId?: string;
    name?: string;
    fps?: number;
    trackFace?: boolean;
    trackPose?: boolean;
    trackHands?: boolean;
    createdAt?: string;
    frames: MotionFrame[];
  }): Promise<MotionRecordingMeta> {
    const {
      employeeId,
      recordingId = `rec_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      name = new Date().toISOString(),
      fps = 30,
      trackFace = true,
      trackPose = true,
      trackHands = true,
      createdAt,
      frames,
    } = params;

    if (!Array.isArray(frames) || frames.length === 0) {
      throw new Error('Cannot save recording with no frames');
    }

    // Filter out untracked data and normalize timestamps (must be relative ms).
    const normalizedFrames: MotionFrame[] = frames.map(frame => {
      const t = typeof frame?.t === 'number' && Number.isFinite(frame.t) ? frame.t : 0;
      const out: MotionFrame = {
        t,
        face: frame.face,
        pose: frame.pose,
        leftHand: frame.leftHand,
        rightHand: frame.rightHand,
      };
      if (!trackFace) delete out.face;
      if (!trackPose) delete out.pose;
      if (!trackHands) {
        delete out.leftHand;
        delete out.rightHand;
      }
      return out;
    });

    let minT = Infinity;
    let maxT = -Infinity;
    for (const f of normalizedFrames) {
      if (typeof f.t === 'number' && Number.isFinite(f.t)) {
        if (f.t < minT) minT = f.t;
        if (f.t > maxT) maxT = f.t;
      }
    }
    if (!Number.isFinite(minT) || !Number.isFinite(maxT)) {
      minT = 0;
      maxT = Math.max(0, (normalizedFrames.length - 1) * (1000 / Math.max(1, fps)));
    }
    const duration = Math.max(0, (maxT - minT) / 1000);

    const fullRecording: MotionRecording = {
      version: CURRENT_VERSION,
      id: recordingId,
      name,
      fps,
      duration,
      frameCount: normalizedFrames.length,
      createdAt: createdAt || new Date().toISOString(),
      employeeId,
      tracks: {
        face: Boolean(trackFace),
        pose: Boolean(trackPose),
        hands: Boolean(trackHands),
      },
      frames: normalizedFrames,
    };

    this.ensureRecordingsDir(employeeId);
    const filePath = this.getRecordingFilePath(employeeId, recordingId);
    await fs.promises.writeFile(filePath, JSON.stringify(fullRecording), 'utf-8');

    console.log(
      `🎬 [MotionRecording] Imported recording: ${recordingId} (${fullRecording.frameCount} frames, ${fullRecording.duration.toFixed(1)}s)`
    );

    return {
      id: fullRecording.id,
      name: fullRecording.name,
      fps: fullRecording.fps,
      duration: fullRecording.duration,
      frameCount: fullRecording.frameCount,
      createdAt: fullRecording.createdAt,
      tracks: fullRecording.tracks,
    };
  }

  /**
   * Cancel an active recording without saving
   */
  cancelRecording(recordingId: string): boolean {
    const existed = this.activeRecordings.has(recordingId);
    this.activeRecordings.delete(recordingId);
    if (existed) {
      console.log(`🎬 [MotionRecording] Cancelled recording: ${recordingId}`);
    }
    return existed;
  }

  /**
   * Check if a recording is currently active
   */
  isRecording(recordingId: string): boolean {
    return this.activeRecordings.has(recordingId);
  }

  /**
   * Get all active recording IDs
   */
  getActiveRecordingIds(): string[] {
    return Array.from(this.activeRecordings.keys());
  }

  /**
   * List all recordings for an agent
   */
  async listRecordings(employeeId: string): Promise<MotionRecordingMeta[]> {
    const dir = this.getRecordingsPath(employeeId);
    if (!fs.existsSync(dir)) {
      return [];
    }

    const files = await fs.promises.readdir(dir);
    const recordings: MotionRecordingMeta[] = [];

    for (const file of files) {
      if (!file.endsWith('.json')) continue;

      try {
        const filePath = path.join(dir, file);
        const content = await fs.promises.readFile(filePath, 'utf-8');
        const recording: MotionRecording = JSON.parse(content);

        recordings.push({
          id: recording.id,
          name: recording.name,
          fps: recording.fps,
          duration: recording.duration,
          frameCount: recording.frameCount,
          createdAt: recording.createdAt,
          tracks: recording.tracks,
        });
      } catch (err) {
        console.warn(`[MotionRecording] Failed to read recording ${file}:`, err);
      }
    }

    // Sort by creation date, newest first
    recordings.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    return recordings;
  }

  /**
   * Load a recording by ID
   */
  async getRecording(employeeId: string, recordingId: string): Promise<MotionRecording | null> {
    const filePath = this.getRecordingFilePath(employeeId, recordingId);
    if (!fs.existsSync(filePath)) {
      return null;
    }

    try {
      const content = await fs.promises.readFile(filePath, 'utf-8');
      return JSON.parse(content) as MotionRecording;
    } catch (err) {
      console.error(`[MotionRecording] Failed to load recording ${recordingId}:`, err);
      return null;
    }
  }

  /**
   * Delete a recording
   */
  async deleteRecording(employeeId: string, recordingId: string): Promise<boolean> {
    const filePath = this.getRecordingFilePath(employeeId, recordingId);
    if (!fs.existsSync(filePath)) {
      return false;
    }

    try {
      await fs.promises.unlink(filePath);
      console.log(`🗑️ [MotionRecording] Deleted recording: ${recordingId}`);
      return true;
    } catch (err) {
      console.error(`[MotionRecording] Failed to delete recording ${recordingId}:`, err);
      return false;
    }
  }
}
