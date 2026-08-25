#!/usr/bin/env node

const assert = require('assert');
const { spawnSync } = require('child_process');
const path = require('path');

const CAPTURE_AUDIO_FLAG = '--capture-audio';

function fail(error) {
  console.error(
    '[smoke-electron-native-deps] FAIL:',
    error instanceof Error ? error.stack || error.message : String(error)
  );
  process.exit(1);
}

function runInsideElectron() {
  if (process.versions.electron) {
    return false;
  }

  const electronBinary = require('electron');
  const result = spawnSync(electronBinary, [__filename, ...process.argv.slice(2)], {
    cwd: path.resolve(__dirname, '..', '..', '..'),
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
    },
    stdio: 'inherit',
  });
  process.exit(typeof result.status === 'number' ? result.status : 1);
}

function waitForPtyExit(ptyProcess) {
  return new Promise((resolve, reject) => {
    let output = '';
    const timeout = setTimeout(() => {
      try {
        ptyProcess.kill();
      } catch {}
      reject(new Error('node-pty smoke timed out'));
    }, 5000);

    ptyProcess.onData(chunk => {
      output += chunk;
    });
    ptyProcess.onExit(({ exitCode }) => {
      clearTimeout(timeout);
      if (exitCode !== 0) {
        reject(new Error(`node-pty exited with ${exitCode}: ${output}`));
        return;
      }
      resolve(output);
    });
  });
}

async function main() {
  if (runInsideElectron()) return;

  const expectedElectron = String(
    require('../package.json').devDependencies.electron
  ).replace(/^[^0-9]+/, '');
  assert.strictEqual(process.versions.electron, expectedElectron);

  const Database = require('better-sqlite3');
  const database = new Database(':memory:');
  assert.strictEqual(database.prepare('select 42 as value').get().value, 42);
  database.close();

  const pty = require('node-pty');
  const isWindows = process.platform === 'win32';
  const ptyProcess = pty.spawn(
    isWindows ? 'cmd.exe' : '/bin/sh',
    isWindows
      ? ['/d', '/s', '/c', 'echo electron-native-smoke']
      : ['-lc', 'printf electron-native-smoke'],
    {
      cols: 80,
      rows: 24,
      cwd: process.cwd(),
      env: process.env,
    }
  );
  const ptyOutput = await waitForPtyExit(ptyProcess);
  assert(ptyOutput.includes('electron-native-smoke'));

  const keytar = require('@github/keytar');
  assert.strictEqual(typeof keytar.getPassword, 'function');

  const robot = require('@hurdlegroup/robotjs');
  const pointer = robot.getMousePos();
  assert(Number.isFinite(pointer.x) && Number.isFinite(pointer.y));

  const createGl = require('gl');
  const gl = createGl(2, 2);
  assert(gl, 'gl failed to create a 2x2 context');
  gl.clearColor(0.25, 0.5, 0.75, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  const pixels = new Uint8Array(16);
  gl.readPixels(0, 0, 2, 2, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  assert(pixels.some(value => value !== 0));
  gl.getExtension('STACKGL_destroy_context')?.destroy();

  const sharp = require('sharp');
  const png = await sharp(Buffer.alloc(12, 127), {
    raw: { width: 2, height: 2, channels: 3 },
  })
    .resize(1, 1)
    .png()
    .toBuffer();
  assert(png.length > 0);

  const qwenAudio = await import('@qwen-code/audio-capture');
  const audioBackend = qwenAudio.createNativeAudioCaptureBackend();
  const audioAuthorization = audioBackend.microphoneAuthorizationStatus();
  let capturedAudioBytes = null;
  if (process.argv.includes(CAPTURE_AUDIO_FLAG)) {
    audioBackend.startRecording({
      sampleRate: 16000,
      channels: 1,
      silenceDetection: false,
    });
    await new Promise(resolve => setTimeout(resolve, 500));
    const audio = audioBackend.stopRecording();
    capturedAudioBytes = audio.byteLength;
    assert(capturedAudioBytes > 0, 'Qwen audio capture returned no PCM bytes');
    assert.strictEqual(audioBackend.isRecording(), false);
  }

  console.log(
    JSON.stringify(
      {
        status: 'PASS',
        platform: process.platform,
        arch: process.arch,
        electron: process.versions.electron,
        modules: process.versions.modules,
        napi: process.versions.napi,
        betterSqlite3: 'query-ok',
        nodePty: 'spawn-ok',
        keytar: 'load-ok',
        robotjs: 'pointer-ok',
        gl: 'render-ok',
        sharp: 'transform-ok',
        qwenAudio: {
          backend: qwenAudio.getPlatformBackendName(),
          authorization: audioAuthorization,
          capturedAudioBytes,
        },
      },
      null,
      2
    )
  );
}

main().catch(fail);