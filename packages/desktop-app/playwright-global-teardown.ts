import { FullConfig } from '@playwright/test';
import { spawn } from 'child_process';

async function globalTeardown(config: FullConfig) {
  console.log('🛑 Stopping Electron app after E2E tests...');
  
  // Kill any remaining Electron processes
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/f', '/im', 'electron.exe'], { stdio: 'ignore' });
    } else {
      spawn('pkill', ['-f', 'electron'], { stdio: 'ignore' });
    }
  } catch (error) {
    console.warn('Could not kill Electron processes:', error);
  }
  
  console.log('✅ Cleanup complete');
}

export default globalTeardown;