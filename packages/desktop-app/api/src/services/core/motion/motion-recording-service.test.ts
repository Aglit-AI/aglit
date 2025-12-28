/// <reference types="jest" />
/**
 * motion-recording-service.test.ts
 *
 * Unit tests for MotionRecordingService - motion capture recording management.
 *
 * Tests:
 * 1. Recording lifecycle (start, add frames, stop, cancel)
 * 2. Frame timestamp adjustment
 * 3. Track filtering (face, pose, hands)
 * 4. Active recording state management
 * 5. File operations (mocked)
 */

import { MotionRecordingService, MotionFrame, MotionRecording } from './motion-recording-service';

// Mock fs module
jest.mock('fs', () => ({
  existsSync: jest.fn(),
  mkdirSync: jest.fn(),
  promises: {
    writeFile: jest.fn().mockResolvedValue(undefined),
    readFile: jest.fn(),
    readdir: jest.fn(),
    unlink: jest.fn().mockResolvedValue(undefined),
  },
}));

// Mock PathManager
jest.mock('../../../utils/path-manager.js', () => ({
  PathManager: {
    getUserDataPath: jest.fn(() => '/mock/user/data'),
  },
}));

describe('MotionRecordingService', () => {
  let service: MotionRecordingService;

  beforeEach(() => {
    service = new MotionRecordingService();
    jest.clearAllMocks();
  });

  describe('Recording Lifecycle', () => {
    it('should start a recording with default parameters', () => {
      const result = service.startRecording({ agentId: 'test-agent' });

      expect(result.id).toMatch(/^rec_\d+_[a-z0-9]+$/);
      expect(result.name).toBeDefined();
      expect(service.isRecording(result.id)).toBe(true);
    });

    it('should start a recording with custom parameters', () => {
      const result = service.startRecording({
        agentId: 'test-agent',
        recordingId: 'custom-id',
        name: 'My Recording',
        fps: 60,
        trackFace: true,
        trackPose: false,
        trackHands: true,
      });

      expect(result.id).toBe('custom-id');
      expect(result.name).toBe('My Recording');
      expect(service.isRecording('custom-id')).toBe(true);
    });

    it('should throw when starting duplicate recording ID', () => {
      service.startRecording({ agentId: 'test-agent', recordingId: 'dup-id' });

      expect(() => {
        service.startRecording({ agentId: 'test-agent', recordingId: 'dup-id' });
      }).toThrow('Recording dup-id is already active');
    });

    it('should cancel a recording without saving', () => {
      const { id } = service.startRecording({ agentId: 'test-agent' });
      expect(service.isRecording(id)).toBe(true);

      const cancelled = service.cancelRecording(id);

      expect(cancelled).toBe(true);
      expect(service.isRecording(id)).toBe(false);
    });

    it('should return false when cancelling non-existent recording', () => {
      const cancelled = service.cancelRecording('non-existent');
      expect(cancelled).toBe(false);
    });
  });

  describe('Frame Management', () => {
    it('should add frames to an active recording', () => {
      const { id } = service.startRecording({ agentId: 'test-agent' });
      const frame: MotionFrame = {
        t: 0,
        face: { jawOpen: 0.5, eyeBlinkLeft: 0.3 },
        pose: { head: [0, 0, 0, 1] },
      };

      const added = service.addFrame(id, frame);

      expect(added).toBe(true);
    });

    it('should return false when adding frame to non-existent recording', () => {
      const frame: MotionFrame = { t: 0, face: { jawOpen: 0.5 } };
      const added = service.addFrame('non-existent', frame);

      expect(added).toBe(false);
    });

    it('should filter out untracked data', async () => {
      const fs = require('fs');
      fs.existsSync.mockReturnValue(false);

      // Create recording that only tracks face
      const { id } = service.startRecording({
        agentId: 'test-agent',
        trackFace: true,
        trackPose: false,
        trackHands: false,
      });

      // Add frame with all data
      const frame: MotionFrame = {
        t: 0,
        face: { jawOpen: 0.5 },
        pose: { head: [0, 0, 0, 1] },
        leftHand: { thumbProximal: [0, 0, 0, 1] },
        rightHand: { indexProximal: [0, 0, 0, 1] },
      };

      service.addFrame(id, frame);

      // Stop and check what was saved
      const meta = await service.stopRecording(id);

      expect(meta).not.toBeNull();
      expect(meta?.tracks.face).toBe(true);
      expect(meta?.tracks.pose).toBe(false);
      expect(meta?.tracks.hands).toBe(false);

      // Verify writeFile was called
      expect(fs.promises.writeFile).toHaveBeenCalled();

      // Parse the saved data to verify filtered frames
      const writeCall = fs.promises.writeFile.mock.calls[0];
      const savedData: MotionRecording = JSON.parse(writeCall[1]);

      expect(savedData.frames[0].face).toBeDefined();
      expect(savedData.frames[0].pose).toBeUndefined();
      expect(savedData.frames[0].leftHand).toBeUndefined();
      expect(savedData.frames[0].rightHand).toBeUndefined();
    });
  });

  describe('Stop Recording', () => {
    it('should save recording with correct metadata', async () => {
      const fs = require('fs');
      fs.existsSync.mockReturnValue(false);

      const { id } = service.startRecording({
        agentId: 'test-agent',
        name: 'Test Recording',
        fps: 30,
      });

      // Add some frames
      for (let i = 0; i < 5; i++) {
        service.addFrame(id, { t: i * 33, face: { jawOpen: i * 0.1 } });
      }

      const meta = await service.stopRecording(id);

      expect(meta).not.toBeNull();
      expect(meta?.id).toBe(id);
      expect(meta?.name).toBe('Test Recording');
      expect(meta?.fps).toBe(30);
      expect(meta?.frameCount).toBe(5);
      expect(meta?.duration).toBeGreaterThanOrEqual(0);
      expect(meta?.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    });

    it('should return null for non-existent recording', async () => {
      const meta = await service.stopRecording('non-existent');
      expect(meta).toBeNull();
    });

    it('should return null for recording with no frames', async () => {
      const { id } = service.startRecording({ agentId: 'test-agent' });
      // Don't add any frames

      const meta = await service.stopRecording(id);
      expect(meta).toBeNull();
    });

    it('should write to correct file path', async () => {
      const fs = require('fs');
      fs.existsSync.mockReturnValue(false);

      const { id } = service.startRecording({
        agentId: 'my-agent',
        recordingId: 'rec-123',
      });

      service.addFrame(id, { t: 0, face: { jawOpen: 0.5 } });
      await service.stopRecording(id);

      expect(fs.promises.writeFile).toHaveBeenCalledWith(
        '/mock/user/data/agents/my-agent/motion-recordings/rec-123.json',
        expect.any(String),
        'utf-8'
      );
    });
  });

  describe('Active Recording State', () => {
    it('should track multiple active recordings', () => {
      service.startRecording({ agentId: 'agent-1', recordingId: 'rec-1' });
      service.startRecording({ agentId: 'agent-2', recordingId: 'rec-2' });
      service.startRecording({ agentId: 'agent-1', recordingId: 'rec-3' });

      const activeIds = service.getActiveRecordingIds();

      expect(activeIds).toHaveLength(3);
      expect(activeIds).toContain('rec-1');
      expect(activeIds).toContain('rec-2');
      expect(activeIds).toContain('rec-3');
    });

    it('should remove recording from active after stop', async () => {
      const fs = require('fs');
      fs.existsSync.mockReturnValue(false);

      const { id } = service.startRecording({ agentId: 'test-agent' });
      service.addFrame(id, { t: 0, face: { jawOpen: 0.5 } });

      expect(service.isRecording(id)).toBe(true);

      await service.stopRecording(id);

      expect(service.isRecording(id)).toBe(false);
    });

    it('should remove recording from active after cancel', () => {
      const { id } = service.startRecording({ agentId: 'test-agent' });

      expect(service.isRecording(id)).toBe(true);

      service.cancelRecording(id);

      expect(service.isRecording(id)).toBe(false);
    });
  });

  describe('MotionFrame Structure', () => {
    it('should accept frames with all tracking data', () => {
      const frame: MotionFrame = {
        t: 0,
        face: { eyeBlinkLeft: 0.5, jawOpen: 0.3, mouthSmileLeft: 0.2 },
        pose: {
          head: [0.1, 0, 0, 0.995],
          neck: [0, 0.05, 0, 0.999],
          spine: [0, 0, 0, 1],
        },
        leftHand: { thumbProximal: [0.3, 0, 0, 0.954] },
        rightHand: { indexProximal: [-0.2, 0, 0, 0.98] },
      };

      expect(frame.t).toBe(0);
      expect(frame.face?.eyeBlinkLeft).toBe(0.5);
      expect(frame.pose?.head).toHaveLength(4);
      expect(frame.leftHand?.thumbProximal).toHaveLength(4);
    });

    it('should accept frames with only face data', () => {
      const frame: MotionFrame = {
        t: 100,
        face: { jawOpen: 0.7 },
      };

      expect(frame.t).toBe(100);
      expect(frame.face).toBeDefined();
      expect(frame.pose).toBeUndefined();
    });

    it('should have valid quaternion structure', () => {
      const frame: MotionFrame = {
        t: 0,
        pose: { head: [0.1, 0.2, 0.3, 0.927] },
      };

      const quaternion = frame.pose!.head;
      expect(quaternion).toHaveLength(4);

      // Verify quaternion is roughly normalized
      const magnitude = Math.sqrt(
        quaternion[0] ** 2 + quaternion[1] ** 2 + quaternion[2] ** 2 + quaternion[3] ** 2
      );
      expect(magnitude).toBeCloseTo(1, 1);
    });
  });

  describe('Recording Data Integrity', () => {
    it('should preserve face blendshape values', async () => {
      const fs = require('fs');
      fs.existsSync.mockReturnValue(false);

      const { id } = service.startRecording({ agentId: 'test-agent' });

      const testFace = {
        eyeBlinkLeft: 0.8,
        eyeBlinkRight: 0.75,
        jawOpen: 0.4,
        mouthSmileLeft: 0.3,
        mouthSmileRight: 0.25,
      };

      service.addFrame(id, { t: 0, face: testFace });
      await service.stopRecording(id);

      const writeCall = fs.promises.writeFile.mock.calls[0];
      const savedData: MotionRecording = JSON.parse(writeCall[1]);

      expect(savedData.frames[0].face).toEqual(testFace);
    });

    it('should preserve bone rotation quaternions', async () => {
      const fs = require('fs');
      fs.existsSync.mockReturnValue(false);

      const { id } = service.startRecording({ agentId: 'test-agent' });

      const testPose = {
        head: [0.1, 0.2, 0.3, 0.927] as [number, number, number, number],
        leftUpperArm: [0.4, -0.1, 0.2, 0.89] as [number, number, number, number],
      };

      service.addFrame(id, { t: 0, pose: testPose });
      await service.stopRecording(id);

      const writeCall = fs.promises.writeFile.mock.calls[0];
      const savedData: MotionRecording = JSON.parse(writeCall[1]);

      expect(savedData.frames[0].pose?.head).toEqual([0.1, 0.2, 0.3, 0.927]);
      expect(savedData.frames[0].pose?.leftUpperArm).toEqual([0.4, -0.1, 0.2, 0.89]);
    });

    it('should calculate relative timestamps', async () => {
      const fs = require('fs');
      fs.existsSync.mockReturnValue(false);

      const { id } = service.startRecording({ agentId: 'test-agent' });

      // Add frames with absolute timestamps (ignored - service calculates relative)
      service.addFrame(id, { t: 999999, face: { jawOpen: 0.1 } });

      // Wait a bit and add another frame
      await new Promise((resolve) => setTimeout(resolve, 50));
      service.addFrame(id, { t: 888888, face: { jawOpen: 0.2 } });

      await service.stopRecording(id);

      const writeCall = fs.promises.writeFile.mock.calls[0];
      const savedData: MotionRecording = JSON.parse(writeCall[1]);

      // First frame should be close to 0
      expect(savedData.frames[0].t).toBeLessThan(50);
      // Second frame should be after first
      expect(savedData.frames[1].t).toBeGreaterThan(savedData.frames[0].t);
    });
  });

  describe('Schema Version', () => {
    it('should save recordings with version 1', async () => {
      const fs = require('fs');
      fs.existsSync.mockReturnValue(false);

      const { id } = service.startRecording({ agentId: 'test-agent' });
      service.addFrame(id, { t: 0, face: { jawOpen: 0.5 } });
      await service.stopRecording(id);

      const writeCall = fs.promises.writeFile.mock.calls[0];
      const savedData: MotionRecording = JSON.parse(writeCall[1]);

      expect(savedData.version).toBe(1);
    });
  });
});
