import { singleton } from 'tsyringe';
import { spawn, exec } from 'child_process';
import { platform } from 'os';
import { access, constants } from 'fs/promises';
import { join } from 'path';
import { homedir } from 'os';

export interface OllamaStatus {
  isInstalled: boolean;
  isRunning: boolean;
  version?: string;
  models?: string[];
}

@singleton()
export class OllamaInstaller {
  private ollamaPath: string;
  private isInstalling = false;

  constructor() {
    this.ollamaPath = this.getOllamaPath();
  }

  private getOllamaPath(): string {
    const os = platform();
    if (os === 'darwin') {
      return join(homedir(), '.local', 'bin', 'ollama');
    } else if (os === 'win32') {
      return join(homedir(), 'AppData', 'Local', 'Programs', 'ollama', 'ollama.exe');
    } else {
      return join(homedir(), '.local', 'bin', 'ollama');
    }
  }

  async install(): Promise<void> {
    if (this.isInstalling) {
      console.log('🔄 Ollama installation already in progress...');
      return;
    }

    this.isInstalling = true;
    
    try {
      console.log('🔧 Checking Ollama installation...');
      
      // Check if already installed
      if (await this.isInstalled()) {
        console.log('✅ Ollama is already installed');
        await this.start();
        return;
      }

      console.log('📥 Installing Ollama...');
      
      const os = platform();
      if (os === 'darwin') {
        await this.installOnMac();
      } else if (os === 'win32') {
        await this.installOnWindows();
      } else {
        await this.installOnLinux();
      }

      console.log('✅ Ollama installation completed');
      await this.start();
      
    } catch (error) {
      console.error('❌ Ollama installation failed:', error);
      throw error;
    } finally {
      this.isInstalling = false;
    }
  }

  private async installOnMac(): Promise<void> {
    return new Promise((resolve, reject) => {
      const curl = spawn('curl', ['-fsSL', 'https://ollama.ai/install.sh']);
      
      curl.stdout.on('data', (data) => {
        console.log(`📥 Downloading: ${data.toString()}`);
      });
      
      curl.stderr.on('data', (data) => {
        console.error(`❌ Error: ${data.toString()}`);
      });
      
      curl.on('close', (code) => {
        if (code === 0) {
          resolve();
        } else {
          reject(new Error(`Installation failed with code ${code}`));
        }
      });
    });
  }

  private async installOnWindows(): Promise<void> {
    return new Promise((resolve, reject) => {
      const winget = spawn('winget', ['install', 'ollama.ollama']);
      
      winget.stdout.on('data', (data) => {
        console.log(`📥 Installing: ${data.toString()}`);
      });
      
      winget.stderr.on('data', (data) => {
        console.error(`❌ Error: ${data.toString()}`);
      });
      
      winget.on('close', (code) => {
        if (code === 0) {
          resolve();
        } else {
          reject(new Error(`Installation failed with code ${code}`));
        }
      });
    });
  }

  private async installOnLinux(): Promise<void> {
    return new Promise((resolve, reject) => {
      const curl = spawn('curl', ['-fsSL', 'https://ollama.ai/install.sh']);
      
      curl.stdout.on('data', (data) => {
        console.log(`📥 Downloading: ${data.toString()}`);
      });
      
      curl.stderr.on('data', (data) => {
        console.error(`❌ Error: ${data.toString()}`);
      });
      
      curl.on('close', (code) => {
        if (code === 0) {
          resolve();
        } else {
          reject(new Error(`Installation failed with code ${code}`));
        }
      });
    });
  }

  private async isInstalled(): Promise<boolean> {
    try {
      await access(this.ollamaPath, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }

  private async start(): Promise<void> {
    try {
      console.log('🚀 Starting Ollama service...');
      
      // Check if Ollama is already running
      const isRunning = await this.checkIfRunning();
      if (isRunning) {
        console.log('✅ Ollama is already running');
        return;
      }

      // Start Ollama in the background
      const ollama = spawn(this.ollamaPath, ['serve'], {
        detached: true,
        stdio: 'ignore'
      });

      ollama.unref();
      
      // Wait a bit for Ollama to start
      await new Promise(resolve => setTimeout(resolve, 2000));
      
      console.log('✅ Ollama service started');
      
    } catch (error) {
      console.error('❌ Failed to start Ollama service:', error);
      throw error;
    }
  }

  private async checkIfRunning(): Promise<boolean> {
    try {
      const response = await fetch('http://localhost:11434/api/tags');
      return response.ok;
    } catch {
      return false;
    }
  }

  async getStatus(): Promise<OllamaStatus> {
    try {
      const isInstalled = await this.isInstalled();
      const isRunning = await this.checkIfRunning();
      
      let version: string | undefined;
      let models: string[] | undefined;
      
      if (isRunning) {
        try {
          // Get version
          const versionResponse = await fetch('http://localhost:11434/api/version');
          if (versionResponse.ok) {
            const versionData = await versionResponse.json();
            version = versionData.version;
          }
          
          // Get models
          const modelsResponse = await fetch('http://localhost:11434/api/tags');
          if (modelsResponse.ok) {
            const modelsData = await modelsResponse.json();
            models = modelsData.models?.map((m: any) => m.name) || [];
          }
        } catch (error) {
          console.error('Error fetching Ollama status:', error);
        }
      }
      
      return {
        isInstalled,
        isRunning,
        version,
        models
      };
      
    } catch (error) {
      console.error('Error getting Ollama status:', error);
      return {
        isInstalled: false,
        isRunning: false
      };
    }
  }
}
