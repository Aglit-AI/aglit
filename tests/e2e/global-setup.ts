import { FullConfig } from '@playwright/test';
import { spawn, ChildProcess } from 'child_process';
import path from 'path';

let electronProcess: ChildProcess | null = null;

async function globalSetup(config: FullConfig) {
  console.log('🚀 Starting Electron app for E2E tests...');
  
  // Build the app first
  console.log('📦 Building Electron app...');
  await new Promise<void>((resolve, reject) => {
    const buildProcess = spawn('npm', ['run', 'build:electron'], {
      stdio: 'inherit',
      cwd: path.resolve(__dirname, '../..'),
    });
    
    buildProcess.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`Build failed with code ${code}`));
      }
    });
  });

  // Start the Electron app
  return new Promise<void>((resolve, reject) => {
    const appPath = path.resolve(__dirname, '../../dist-electron/desktop-app/electron/main.js');
    
    electronProcess = spawn('electron', [appPath], {
      stdio: 'pipe', // Capture output for debugging
      env: {
        ...process.env,
        NODE_ENV: 'test',
        HEADLESS: 'false', // Show the Electron window for debugging
      },
    });

    electronProcess.stdout?.on('data', (data) => {
      console.log(`[Electron] ${data}`);
    });

    electronProcess.stderr?.on('data', (data) => {
      console.error(`[Electron Error] ${data}`);
    });

    electronProcess.on('error', (error) => {
      console.error('Failed to start Electron process:', error);
      reject(error);
    });

    // Wait a bit for the app to start
    setTimeout(() => {
      if (electronProcess && !electronProcess.killed) {
        console.log('✅ Electron app started successfully');
        resolve();
      } else {
        reject(new Error('Electron process died during startup'));
      }
    }, 3000);
  });
}

export default globalSetup;
