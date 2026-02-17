#!/usr/bin/env npx tsx
/**
 * LAN-focused smoke test for custom_bambu + custom_blender.
 *
 * Prerequisites:
 *   - Dev server running (pnpm run dev)
 *   - Blender installed (or set BLENDER_PATH)
 *   - For printing: provide a pre-sliced file via BAMBU_PRINT_FILE
 *
 * Optional env:
 *   RUN_BAMBU_E2E=true
 *   RUN_BAMBU_PRINT=true
 *   RUN_BAMBU_LIVE_STREAM=true
 *   BAMBU_PRINT_FILE=/path/to/file.gcode (or .3mf)
 *   BAMBU_SUBMIT_URL=https://<printer-or-gateway>/...
 *   BAMBU_PRINTER_ID=<system printer name> (fallback if no submit URL)
 *   BAMBU_STATUS_URL=https://<printer-or-gateway>/...
 *   BAMBU_CAMERA_URL=http://... or rtsp://...
 *   BAMBU_CAMERA_SNAPSHOT_URL=http://...
 *   BAMBU_ACCESS_CODE=<lan access code>
 *   RUN_BAMBU_CONTROL=true
 *   BAMBU_AGENT_ID=root-agent
 *   BAMBU_SESSION_ID=<optional session id>
 *   BAMBU_STREAM_WINDOW_ID=<optional window id>
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { TestHarness } from '@aglit-ai/testing';

const harness = new TestHarness();

const envFlag = (key: string): boolean => {
  const raw = process.env[key];
  return raw === 'true' || raw === '1';
};

const envValue = (key: string): string | undefined => {
  const raw = process.env[key];
  if (!raw) return undefined;
  const trimmed = raw.trim();
  return trimmed ? trimmed : undefined;
};

const parseJsonEnv = (key: string): Record<string, string> | undefined => {
  const raw = envValue(key);
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, string>;
    }
  } catch (error) {
    console.warn(`Failed to parse ${key} as JSON; ignoring.`);
  }
  return undefined;
};

const fileExists = (filePath?: string): boolean => {
  if (!filePath) return false;
  try {
    return fs.existsSync(filePath);
  } catch {
    return false;
  }
};

const delay = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

const isBlenderAvailable = (): boolean => {
  const envPath = envValue('BLENDER_PATH');
  if (envPath && fs.existsSync(envPath)) return true;
  if (process.platform === 'darwin') {
    return fs.existsSync('/Applications/Blender.app/Contents/MacOS/Blender');
  }
  if (process.platform === 'win32') {
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
    const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const candidates = [
      path.join(programFiles, 'Blender Foundation', 'Blender', 'blender.exe'),
      path.join(programFiles, 'Blender Foundation', 'Blender 4.0', 'blender.exe'),
      path.join(programFiles, 'Blender Foundation', 'Blender 3.6', 'blender.exe'),
      path.join(programFilesX86, 'Blender Foundation', 'Blender', 'blender.exe'),
    ];
    return candidates.some(candidate => fs.existsSync(candidate));
  }
  const linuxCandidates = ['/usr/bin/blender', '/usr/local/bin/blender', '/snap/bin/blender'];
  return linuxCandidates.some(candidate => fs.existsSync(candidate));
};

const run = async (): Promise<void> => {
  if (!envFlag('RUN_BAMBU_E2E')) {
    console.log('RUN_BAMBU_E2E not set; skipping Bambu/Blender E2E test.');
    return;
  }

  const available = await harness.ensureServerAvailable();
  if (!available) {
    throw new Error('Server not available. Start with "pnpm run dev".');
  }

  const listResult = await harness.executeCustomTool(
    'custom_bambu',
    { action: 'list_printers', x_aglit_ai_tool_reason: 'E2E: list printers' },
    'root-agent'
  );
  if (!listResult.success) {
    console.warn('list_printers failed:', listResult.error || listResult.response);
  } else {
    console.log('list_printers ok');
  }

  let stlPath: string | undefined;
  if (isBlenderAvailable()) {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-bambu-test-'));
    const blendPath = path.join(tempDir, 'tiny-cube.blend');
    stlPath = path.join(tempDir, 'tiny-cube.stl');

    const createBlend = await harness.executeCustomTool(
      'custom_blender',
      {
        action: 'add_primitive',
        primitive: 'cube',
        size: 0.01,
        outputPath: blendPath,
        x_aglit_ai_tool_reason: 'E2E: create tiny cube in Blender',
      },
      'root-agent',
      { timeout: 120000 }
    );

    if (!createBlend.success) {
      console.warn(
        'custom_blender add_primitive failed:',
        createBlend.error || createBlend.response
      );
    } else {
      const exportMesh = await harness.executeCustomTool(
        'custom_blender',
        {
          action: 'export_mesh',
          filePath: blendPath,
          outputPath: stlPath,
          exportFormat: 'stl',
          overwrite: true,
          x_aglit_ai_tool_reason: 'E2E: export tiny cube STL',
        },
        'root-agent',
        { timeout: 120000 }
      );

      if (!exportMesh.success) {
        console.warn('custom_blender export_mesh failed:', exportMesh.error || exportMesh.response);
      } else {
        console.log(`Blender STL export complete: ${stlPath}`);
      }
    }
  } else {
    console.log('Blender not found; skipping Blender export.');
  }

  const statusUrl = envValue('BAMBU_STATUS_URL');
  if (statusUrl) {
    const statusResult = await harness.executeCustomTool(
      'custom_bambu',
      {
        action: 'get_status',
        statusUrl,
        accessCode: envValue('BAMBU_ACCESS_CODE'),
        accessToken: envValue('BAMBU_ACCESS_TOKEN'),
        x_aglit_ai_tool_reason: 'E2E: get printer status',
      },
      'root-agent',
      { timeout: 60000 }
    );
    if (!statusResult.success) {
      console.warn('get_status failed:', statusResult.error || statusResult.response);
    } else {
      console.log('get_status ok');
    }
  }

  const cameraUrl = envValue('BAMBU_CAMERA_URL');
  if (cameraUrl) {
    const cameraResult = await harness.executeCustomTool(
      'custom_bambu',
      {
        action: 'open_camera',
        cameraUrl,
        openInBrowser: false,
        x_aglit_ai_tool_reason: 'E2E: open camera URL',
      },
      'root-agent'
    );
    if (!cameraResult.success) {
      console.warn('open_camera failed:', cameraResult.error || cameraResult.response);
    } else {
      console.log('open_camera ok');
    }
  }

  const snapshotUrl = envValue('BAMBU_CAMERA_SNAPSHOT_URL');
  if (snapshotUrl) {
    const snapshotResult = await harness.executeCustomTool(
      'custom_bambu',
      {
        action: 'get_camera_snapshot',
        cameraSnapshotUrl: snapshotUrl,
        accessToken: envValue('BAMBU_ACCESS_TOKEN'),
        x_aglit_ai_tool_reason: 'E2E: camera snapshot',
      },
      'root-agent',
      { timeout: 60000 }
    );
    if (!snapshotResult.success) {
      console.warn('get_camera_snapshot failed:', snapshotResult.error || snapshotResult.response);
    } else {
      console.log('get_camera_snapshot ok');
    }
  }

  if (envFlag('RUN_BAMBU_CONTROL')) {
    const host = envValue('BAMBU_PRINTER_HOST');
    const serial = envValue('BAMBU_PRINTER_SERIAL');
    const accessCode = envValue('BAMBU_ACCESS_CODE');
    if (!host || !serial || !accessCode) {
      console.warn('Missing BAMBU_PRINTER_HOST/serial/access code; skipping control actions.');
    } else {
      const lightOn = await harness.executeCustomTool(
        'custom_bambu',
        {
          action: 'light_on',
          printerHost: host,
          serial,
          accessCode,
          x_aglit_ai_tool_reason: 'E2E: turn light on',
        },
        'root-agent',
        { timeout: 30000 }
      );
      if (!lightOn.success) {
        console.warn('light_on failed:', lightOn.error || lightOn.response);
      } else {
        console.log('light_on ok');
      }

      const lightOff = await harness.executeCustomTool(
        'custom_bambu',
        {
          action: 'light_off',
          printerHost: host,
          serial,
          accessCode,
          x_aglit_ai_tool_reason: 'E2E: turn light off',
        },
        'root-agent',
        { timeout: 30000 }
      );
      if (!lightOff.success) {
        console.warn('light_off failed:', lightOff.error || lightOff.response);
      } else {
        console.log('light_off ok');
      }
    }
  }

  if (envFlag('RUN_BAMBU_LIVE_STREAM')) {
    const snapshotUrl = envValue('BAMBU_CAMERA_SNAPSHOT_URL');
    if (!snapshotUrl) {
      console.warn('BAMBU_CAMERA_SNAPSHOT_URL missing; skipping live stream test.');
    } else {
      const agentId = envValue('BAMBU_AGENT_ID') || 'root-agent';
      const sessionId = envValue('BAMBU_SESSION_ID') || `bambu-live-${Date.now().toString(36)}`;
      const windowId =
        envValue('BAMBU_STREAM_WINDOW_ID') ||
        `bambu-camera-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`;

      const emitResult = await harness.executeCustomTool(
        'custom_bambu',
        {
          action: 'emit_live_stream',
          cameraSnapshotUrl: snapshotUrl,
          accessToken: envValue('BAMBU_ACCESS_TOKEN'),
          cameraHeaders: parseJsonEnv('BAMBU_CAMERA_HEADERS'),
          agentId,
          sessionId,
          appId: 'custom_bambu',
          appName: 'Bambu A1',
          windowId,
          windowName: 'Bambu A1 Camera',
          x_aglit_ai_tool_reason: 'E2E: emit live stream frame',
        },
        agentId,
        { sessionId, timeout: 60000 }
      );

      if (!emitResult.success) {
        console.warn('emit_live_stream failed:', emitResult.error || emitResult.response);
      } else {
        console.log('emit_live_stream ok');
      }

      let foundStream = false;
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const viewResult = await harness.executeTool(
          'p1_system',
          { action: 'view_live_streams' },
          agentId,
          { sessionId, timeout: 20000 }
        );

        const streams =
          viewResult.rawResult?._meta?.result?.streams ??
          viewResult.rawResult?.result?.streams ??
          [];
        if (Array.isArray(streams)) {
          foundStream = streams.some(
            (stream: any) =>
              stream?.streamType === 'custom_bambu' ||
              stream?.title?.toLowerCase?.().includes('bambu')
          );
        }

        if (foundStream) {
          console.log('live stream verified via p1_system view_live_streams');
          break;
        }

        await delay(750);
      }

      if (!foundStream) {
        console.warn('live stream not found in view_live_streams output.');
      }
    }
  }

  if (envFlag('RUN_BAMBU_PRINT')) {
    const printFile = envValue('BAMBU_PRINT_FILE');
    if (!fileExists(printFile)) {
      console.warn('BAMBU_PRINT_FILE missing or not found; skipping send_print.');
      console.warn(`Blender STL (if created) is at: ${stlPath ?? 'n/a'}`);
    } else {
      const sendResult = await harness.executeCustomTool(
        'custom_bambu',
        {
          action: 'send_print',
          filePath: printFile,
          submitUrl: envValue('BAMBU_SUBMIT_URL'),
          printerId: envValue('BAMBU_PRINTER_ID'),
          accessCode: envValue('BAMBU_ACCESS_CODE'),
          accessToken: envValue('BAMBU_ACCESS_TOKEN'),
          x_aglit_ai_tool_reason: 'E2E: send print job',
        },
        'root-agent',
        { timeout: 120000 }
      );

      if (!sendResult.success) {
        console.warn('send_print failed:', sendResult.error || sendResult.response);
      } else {
        console.log('send_print ok');
      }
    }
  }
};

run().catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
